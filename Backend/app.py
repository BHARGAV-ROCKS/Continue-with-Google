from flask import Flask, request, jsonify
from flask_pymongo import PyMongo
from flask_cors import CORS
import os
from dotenv import load_dotenv
from datetime import datetime
import pyotp

load_dotenv()

app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}})


app.config["MONGO_URI"] = os.getenv("MONGODB_URI")
mongo = PyMongo(app)

ADMIN_EMAIL = os.getenv("ADMIN_EMAIL")
TOTP_ISSUER = os.getenv("TOTP_ISSUER", "OfficeApp")

@app.route('/')
def home():
    return "Welcome to the API!"

@app.route('/test-db')
def test_db():
    try:
        mongo.db.users.find_one()  # Test a simple query
        return jsonify({"message": "Database connection successful"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route('/api/users', methods=['POST', 'OPTIONS'])
def add_user():
    if request.method == 'OPTIONS':
        # Handle preflight request
        response = jsonify()
        response.headers.add('Access-Control-Allow-Origin', 'http://localhost:5173')
        response.headers.add('Access-Control-Allow-Headers', 'Content-Type')
        response.headers.add('Access-Control-Allow-Methods', 'POST')
        return response

    user_data = request.json
    print("Received user data:", user_data) 
    name = user_data.get('name')
    email = user_data.get('email')

    if not name or not email:
        return jsonify({"error": "Name and email are required"}), 400

    user = {
        "name": name,
        "email": email
    }

    mongo.db.users.insert_one(user)
    print("User inserted successfully:", user)
    return jsonify(user), 201


# ------------------ Admin TOTP Setup (simple) ------------------
@app.route('/admin/totp/setup', methods=['POST'])
def admin_totp_setup():
    if not ADMIN_EMAIL:
        return jsonify({"error": "ADMIN_EMAIL not configured in environment"}), 400

    try:
        secret = pyotp.random_base32()
        # Upsert single admin document
        mongo.db.admin_config.update_one(
            {"email": ADMIN_EMAIL},
            {"$set": {"email": ADMIN_EMAIL, "totp_secret": secret}},
            upsert=True,
        )

        otp_uri = pyotp.totp.TOTP(secret).provisioning_uri(name=ADMIN_EMAIL, issuer_name=TOTP_ISSUER)
        return jsonify({
            "email": ADMIN_EMAIL,
            "secret": secret,
            "otpauth_uri": otp_uri,
            "note": "Scan this in Google Authenticator (use otpauth URI) or manually enter the secret.",
        })
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ------------------ Staff Code Verification ------------------
@app.route('/auth/admin-totp/verify', methods=['POST'])
def verify_admin_totp():
    data = request.get_json(silent=True) or {}
    code = str(data.get('code', '')).strip()
    user_email = str(data.get('user_email', '')).strip()

    if not user_email or not code:
        return jsonify({"error": "Missing code or user_email"}), 400

    try:
        admin_cfg = mongo.db.admin_config.find_one({"email": ADMIN_EMAIL})
        if not admin_cfg or not admin_cfg.get("totp_secret"):
            return jsonify({"error": "Admin TOTP not set up"}), 400

        secret = admin_cfg["totp_secret"]
        totp = pyotp.TOTP(secret)
        success = bool(totp.verify(code, valid_window=1))

        # Log attempt
        try:
            mongo.db.auth_attempts.insert_one({
                "user_email": user_email,
                "method": "totp",
                "success": success,
                "ip_address": request.headers.get("X-Forwarded-For", request.remote_addr),
                "attempted_at": datetime.utcnow(),
            })
        except Exception:
            pass

        if success:
            return jsonify({"ok": True}), 200
        return jsonify({"ok": False, "error": "Invalid code"}), 401
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ------------------ USER-SPECIFIC TOTP (no admin) ------------------
@app.route('/user/totp/status', methods=['GET'])
def user_totp_status():
    email = (request.args.get('email') or '').strip()
    if email:
        cfg = mongo.db.user_totp.find_one({"email": email})
        return jsonify({"has_totp": bool(cfg and cfg.get("secret"))})
    # Global (no email)
    cfg = mongo.db.app_totp.find_one({"key": "global"})
    return jsonify({"has_totp": bool(cfg and cfg.get("secret"))})


@app.route('/user/totp/setup', methods=['GET', 'POST'])
def user_totp_setup():
    if request.method == 'GET':
        email = str((request.args.get('email') or '').strip())
        name = str((request.args.get('name') or '').strip())
    else:
        data = request.get_json(silent=True) or {}
        email = str((data.get('email') or '').strip())
        name = str((data.get('name') or '').strip())

    if email:
        # Per-user secret with stored display name
        cfg = mongo.db.user_totp.find_one({"email": email})
        if cfg and cfg.get("secret"):
            secret = cfg["secret"]
        else:
            secret = pyotp.random_base32()
        mongo.db.user_totp.update_one(
            {"email": email},
            {"$set": {"email": email, "name": name or cfg.get('name') if cfg else name, "secret": secret, "updated_at": datetime.utcnow(), "created_at": cfg.get('created_at') if cfg else datetime.utcnow()}},
            upsert=True,
        )
        otp_uri = pyotp.totp.TOTP(secret).provisioning_uri(name=email, issuer_name=TOTP_ISSUER)
        return jsonify({"email": email, "otpauth_uri": otp_uri})
    else:
        # Global secret (no email path)
        cfg = mongo.db.app_totp.find_one({"key": "global"})
        if cfg and cfg.get("secret"):
            secret = cfg["secret"]
        else:
            secret = pyotp.random_base32()
            mongo.db.app_totp.update_one(
                {"key": "global"},
                {"$set": {"key": "global", "secret": secret, "created_at": datetime.utcnow()}},
                upsert=True,
            )
        # Use a display label for global TOTP
        label = os.getenv("TOTP_LABEL", "OfficeApp")
        otp_uri = pyotp.totp.TOTP(secret).provisioning_uri(name=label, issuer_name=TOTP_ISSUER)
        return jsonify({"otpauth_uri": otp_uri})


@app.route('/auth/user-totp/verify', methods=['POST'])
def user_totp_verify():
    data = request.get_json(silent=True) or {}
    email = str((data.get('email') or '').strip())
    code = str(data.get('code', '')).strip()
    if not code:
        return jsonify({"error": "code required"}), 400

    profile = None
    if email:
        cfg = mongo.db.user_totp.find_one({"email": email})
        if not cfg or not cfg.get("secret"):
            return jsonify({"error": "TOTP not set up"}), 400
        secret = cfg["secret"]
        profile = {"name": cfg.get("name") or email, "email": email}
    else:
        cfg = mongo.db.app_totp.find_one({"key": "global"})
        if not cfg or not cfg.get("secret"):
            return jsonify({"error": "TOTP not set up"}), 400
        secret = cfg["secret"]

    totp = pyotp.TOTP(secret)
    success = bool(totp.verify(code, valid_window=1))

    try:
        mongo.db.auth_attempts.insert_one({
            "user_email": email or "GLOBAL",
            "method": "user_totp",
            "success": success,
            "ip_address": request.headers.get("X-Forwarded-For", request.remote_addr),
            "attempted_at": datetime.utcnow(),
        })
    except Exception:
        pass

    if success:
        resp = {"ok": True}
        if profile:
            resp["profile"] = profile
        return jsonify(resp), 200
    return jsonify({"ok": False, "error": "Invalid code"}), 401

if __name__ == '__main__':
    app.run(port=5000)