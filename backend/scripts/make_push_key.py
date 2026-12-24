"""Print a new VAPID private key for VAPID_PRIVATE_KEY (phone and laptop notifications). From backend/:

    .venv\\Scripts\\python scripts\\make_push_key.py | Set-Clipboard

Paste it into the host's secret settings (Render: Environment). Never commit it. Make it once: a new key ends every
existing subscription, and each device then has to turn notifications on again.
"""

import base64

from cryptography.hazmat.primitives.asymmetric import ec


def new_key() -> str:
    value = ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value
    return base64.urlsafe_b64encode(value.to_bytes(32, "big")).decode().rstrip("=")


if __name__ == "__main__":
    print(new_key())
