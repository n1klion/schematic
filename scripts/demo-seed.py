#!/usr/bin/env python3
"""Fills a local Schematic with demo projects to click through (run scripts/dev-seed.sh first).

Creates, for dev@schematic.test (owner) with dev2@schematic.test as an editor:
  - "Shop (PostgreSQL)": two revisions, comment threads (open, replied, resolved), an agent comment
  - "Shop (MongoDB)": embedded documents, one revision plus unpublished draft changes
  - "Analytics (3 databases)": cross-database refs, an open proposal from an agent token
  - "Stress test": web/public/stress.schm if it exists (cargo run --release -p schematic-core --example bench)

Each run adds new projects; delete old ones in the UI if needed. Server: $SERVER (default http://127.0.0.1:8080).
"""

import http.cookiejar
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

SERVER = os.environ.get("SERVER", "http://127.0.0.1:8080")
ROOT = pathlib.Path(__file__).resolve().parent.parent
PASSWORD = "schematic-dev"


class Client:
    def __init__(self, token=None):
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.token = token

    def call(self, method, path, body=None, ok=(200, 201, 204)):
        headers = {"Content-Type": "application/json", "Origin": SERVER}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(SERVER + "/api" + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req) as resp:
                status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        if status not in ok:
            sys.exit(f"{method} {path} -> {status}: {raw.decode(errors='replace')}")
        return json.loads(raw) if raw else None

    def login(self, email):
        self.call("POST", "/auth/login", {"email": email, "password": PASSWORD})
        return self


def example(name):
    return (ROOT / "spec" / "examples" / name).read_text()


def replace(text, old, new):
    if old not in text:
        sys.exit(f"demo edit anchor not found: {old!r}")
    return text.replace(old, new, 1)


def project(c, name, description, text):
    p = c.call("POST", "/projects", {"name": name, "description": description})
    f = c.call("GET", f"/projects/{p['id']}/files")[0]
    save(c, p["id"], f, text)
    return p["id"], f


def save(c, pid, f, text):
    current = c.call("GET", f"/projects/{pid}/files/{f['id']}")
    c.call("PUT", f"/projects/{pid}/files/{f['id']}", {"text": text, "base_version": current["version"]})


def publish(c, pid, message):
    return c.call("POST", f"/projects/{pid}/revisions", {"message": message})["number"]


def thread(c, pid, f, table, column, body):
    anchor = {"file_id": f["id"], "table": table, "body": body}
    if column:
        anchor["column"] = column
    return c.call("POST", f"/projects/{pid}/comments", anchor)["id"]


def main():
    dev = Client().login("dev@schematic.test")
    dev2 = Client().login("dev2@schematic.test")

    # Shop (PostgreSQL): history, comments.
    shop = example("shop-postgres.schm")
    pid, f = project(dev, "Shop (PostgreSQL)", "Online shop: customers, catalog, orders", shop)
    dev.call("POST", f"/projects/{pid}/members", {"email": "dev2@schematic.test", "role": "editor"})
    publish(dev, pid, "Initial shop schema")
    shop2 = replace(
        shop,
        "  table coupons {",
        "  table wishlists {\n"
        "    id uuid [pk]\n"
        "    customer_id uuid [not null, ref: > customers.id]\n"
        "    variant_id uuid [not null, ref: > product_variants.id]\n"
        "    created_at timestamptz [not null, default: `now()`]\n"
        "  }\n\n"
        "  table coupons {",
    )
    shop2 = replace(shop2, "customers, addresses, carts, cart_items", "customers, addresses, carts, cart_items, wishlists")
    save(dev, pid, f, shop2)
    publish(dev, pid, "Add wishlists")
    t = thread(dev2, pid, f, "shop.orders", "status", "Do we need a `refunded` status, or is that tracked in payments?")
    dev.call("POST", f"/projects/{pid}/comments/{t}/replies", {"body": "Payments track it (succeeded_at plus a refund row). Keeping the enum as is."})
    thread(dev2, pid, f, "shop.customers", "email", "Should this be case-insensitive? citext would make the unique index do the right thing.")
    t = thread(dev, pid, f, "shop.carts", None, "Carts older than 30 days are purged by the nightly job.")
    dev.call("POST", f"/projects/{pid}/comments/{t}/resolve")

    # Agent token: comments and proposals are attributed to it.
    tok = dev.call("POST", "/tokens", {"name": "Claude Code (demo)", "scopes": ["read", "comment"]})
    agent = Client(tok["token"])
    thread(agent, pid, f, "shop.products", None, "The catalog sync job needs `updated_at` here to fetch changes incrementally.")

    # Shop (MongoDB): embedded documents, unpublished draft changes.
    mongo = example("shop-mongo.schm")
    mid, mf = project(dev, "Shop (MongoDB)", "The same shop as MongoDB collections with embedded documents", mongo)
    publish(dev, mid, "Initial collections")
    save(dev, mid, mf, replace(mongo, "    email String [not null]\n", "    email String [not null]\n    phone String\n"))

    # Analytics: three engines, cross-database refs, an open proposal from the agent.
    analytics = example("analytics.schm")
    aid, af = project(dev, "Analytics (3 databases)", "PostgreSQL + MongoDB + ClickHouse with cross-database refs", analytics)
    dev.call("POST", f"/projects/{aid}/members", {"email": "dev2@schematic.test", "role": "editor"})
    base = publish(dev, aid, "Initial analytics schema")
    proposed = replace(
        analytics,
        "    created_at timestamp with time zone [not null, default: `now()`]\n    note: 'Registered users'",
        "    created_at timestamp with time zone [not null, default: `now()`]\n"
        "    last_seen_at timestamptz\n"
        "    note: 'Registered users'",
    )
    proposed = replace(
        proposed,
        "  table daily_views [",
        "  table sessions [engine: MergeTree, order_by: `(user_id, started_at)`] {\n"
        "    session_id UUID\n"
        "    user_id UInt64 [ref: > main.users.id]\n"
        "    started_at DateTime64(3, 'UTC')\n"
        "    duration_s UInt32\n"
        "  }\n\n"
        "  table daily_views [",
    )
    agent.call(
        "POST",
        f"/projects/{aid}/proposals",
        {
            "title": "Track user sessions",
            "description": "Adds events.sessions for session analytics and main.users.last_seen_at,\n"
            "updated by the session collector.",
            "base_revision": base,
            "files": [{"path": af["path"], "text": proposed}],
        },
    )
    dev.call("DELETE", f"/tokens/{tok['id']}")

    # Stress test.
    stress = ROOT / "web" / "public" / "stress.schm"
    if stress.exists():
        sid, _ = project(dev, "Stress test", "Generated schema for rendering benchmarks", stress.read_text())
        publish(dev, sid, "Generated")

    print("Demo projects created. Sign in as dev@schematic.test or dev2@schematic.test (password schematic-dev).")


if __name__ == "__main__":
    main()
