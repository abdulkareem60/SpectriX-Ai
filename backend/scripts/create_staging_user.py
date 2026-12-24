"""Create the shared staging login in a REAL Firebase project and give it a `role` custom claim.

Run once by the project owner, from backend/, with the project's service-account key:

    $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\\path\\to\\service-account-key.json"
    .venv\\Scripts\\python scripts\\create_staging_user.py --project <project-id> --email <login-email>

The password is asked for at the prompt (or read from the STAGING_PASSWORD environment variable). It is
never stored, printed or passed on the command line. Running it again for the same email resets the
password and role and re-enables the account.

    ... --email <login-email> --disable     turns the login off (no password needed). To turn it back on,
                                            run the script again without --disable (it asks for the password)

This script refuses to run against the Auth emulator or a `demo-` project (use dev_operator_token.py for
those), and refuses short passwords. The staging password must be long and random, and different from the
local-development one in dev_operator_token.py, because that one is public in this repository.
"""

import argparse
import getpass
import os
import sys

MIN_PASSWORD_LENGTH = 20
ROLES = ("operator", "supervisor", "admin")
KNOWN_PUBLIC_PASSWORDS = {"local-dev-only-password"}  # the emulator password in dev_operator_token.py


def password_problem(password: str) -> str | None:
    """Why this password is not acceptable for staging, or None if it is."""
    if password in KNOWN_PUBLIC_PASSWORDS:
        return "that is the local-development password, which is public in this repository"
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"use at least {MIN_PASSWORD_LENGTH} characters (a random one from your password manager)"
    if len(set(password)) < 8:
        return "that password has too few different characters"
    return None


def target_problem(project: str, env: dict[str, str]) -> str | None:
    """Why this run must not go ahead, or None. Staging users belong in a real project only."""
    if env.get("FIREBASE_AUTH_EMULATOR_HOST"):
        return "FIREBASE_AUTH_EMULATOR_HOST is set; this script is for a real Firebase project (unset it)"
    if project.startswith("demo-"):
        return f"'{project}' is an emulator-only project ID; use the real staging project ID"
    return None


def ensure_user(auth, email: str, password: str, role: str) -> str:
    """Create the user or reset an existing one, enable it and set its role claim. Returns the action taken.

    `auth` is the firebase_admin.auth module (passed in so tests can supply a fake).
    """
    try:
        user = auth.get_user_by_email(email)
    except auth.UserNotFoundError:
        user = auth.create_user(email=email, password=password, email_verified=True, disabled=False)
        action = "created"
    else:
        user = auth.update_user(user.uid, password=password, disabled=False)
        action = "updated"
    auth.set_custom_user_claims(user.uid, {"role": role})
    return action


def set_disabled(auth, email: str, disabled: bool) -> None:
    user = auth.get_user_by_email(email)
    auth.update_user(user.uid, disabled=disabled)


def read_password(env: dict[str, str]) -> str:
    password = env.get("STAGING_PASSWORD", "")
    if password:
        return password
    first = getpass.getpass("Shared login password (input is hidden): ")
    if getpass.getpass("Repeat the password: ") != first:
        raise SystemExit("The two passwords differ. Nothing was changed.")
    return first


def main(argv: list[str] | None = None, env: dict[str, str] | None = None) -> int:
    env = dict(os.environ) if env is None else env
    p = argparse.ArgumentParser(description="Create or update the shared staging login (real Firebase project).")
    p.add_argument("--project", required=True, help="the real Firebase project ID")
    p.add_argument("--email", required=True, help="the shared login email")
    p.add_argument("--role", default="supervisor", choices=ROLES)
    p.add_argument("--disable", action="store_true", help="turn the login off instead of creating or updating it")
    a = p.parse_args(argv)

    problem = target_problem(a.project, env)
    if problem:
        print(f"Refusing to run: {problem}.", file=sys.stderr)
        return 2

    password = ""
    if not a.disable:
        password = read_password(env)
        problem = password_problem(password)
        if problem:
            print(f"Password rejected: {problem}. Nothing was changed.", file=sys.stderr)
            return 2

    import firebase_admin
    from firebase_admin import auth, credentials

    if not env.get("GOOGLE_APPLICATION_CREDENTIALS"):
        print("Set GOOGLE_APPLICATION_CREDENTIALS to the path of the service-account key file first.", file=sys.stderr)
        return 2
    firebase_admin.initialize_app(credentials.ApplicationDefault(), {"projectId": a.project})

    try:
        if a.disable:
            set_disabled(auth, a.email, True)
            print(f"{a.email} is now disabled. Run again without --disable to turn it back on.")
        else:
            action = ensure_user(auth, a.email, password, a.role)
            print(f"{a.email} {action} with role '{a.role}'.")
    except auth.UserNotFoundError:
        print(f"No user {a.email} in project {a.project}.", file=sys.stderr)
        return 1
    except Exception as e:  # network, permissions, or a wrong project ID
        print(f"Firebase error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
