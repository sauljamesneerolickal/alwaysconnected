
import { DurableObject } from "cloudflare:workers";

const ROOM_NAME = "alwaysconnected";

async function hashToken(token) {
    const data = new TextEncoder().encode(token);
    const hash = await crypto.subtle.digest("SHA-256", data);

    return Array.from(new Uint8Array(hash))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

function generateToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));

    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=/g, "");
}

function jsonResponse(data, status = 200) {
    return Response.json(data, {
        status,
        headers: {
            "Cache-Control": "no-store"
        }
    });
}

export class MyDurableObject extends DurableObject {

    constructor(ctx, env) {
        super(ctx, env);

        this.ctx.blockConcurrencyWhile(async () => {
            const sql = this.ctx.storage.sql;

            sql.exec(`
                CREATE TABLE IF NOT EXISTS participants (
                    id TEXT PRIMARY KEY,
                    role TEXT NOT NULL UNIQUE
                        CHECK (role IN ('owner', 'recipient')),
                    token_hash TEXT NOT NULL UNIQUE,
                    active INTEGER NOT NULL DEFAULT 1
                        CHECK (active IN (0, 1)),
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    sender_id TEXT NOT NULL,
                    recipient_id TEXT NOT NULL,
                    content TEXT NOT NULL
                        CHECK (length(content) BETWEEN 1 AND 2000),
                    created_at INTEGER NOT NULL,
                    read_at INTEGER,
                    FOREIGN KEY (sender_id) REFERENCES participants(id),
                    FOREIGN KEY (recipient_id) REFERENCES participants(id)
                );

                CREATE INDEX IF NOT EXISTS idx_messages_created_at
                ON messages(created_at);
            `);
        });
    }

    async getHealth() {
        const tables = this.ctx.storage.sql.exec(`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
            AND name IN ('participants', 'messages')
            ORDER BY name;
        `).toArray();

        const messageCount = this.ctx.storage.sql.exec(`
            SELECT COUNT(*) AS total FROM messages;
        `).one();

        return {
            database: "connected",
            tables: tables.map(table => table.name),
            messageCount: messageCount.total
        };
    }

    async initializeParticipants(ownerHash, recipientHash) {
        const sql = this.ctx.storage.sql;

        const existing = sql.exec(`
            SELECT COUNT(*) AS total FROM participants;
        `).one();

        // Initial setup can only happen once.
        if (existing.total > 0) {
            return false;
        }

        const now = Date.now();

        sql.exec(`
            INSERT INTO participants
                (id, role, token_hash, active, created_at)
            VALUES (?, ?, ?, 1, ?);
        `, "owner", "owner", ownerHash, now);

        sql.exec(`
            INSERT INTO participants
                (id, role, token_hash, active, created_at)
            VALUES (?, ?, ?, 1, ?);
        `, "recipient", "recipient", recipientHash, now);

        return true;
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        // One-time private link generation.
        if (url.pathname === "/api/setup" && request.method === "POST") {

            if (!env.SETUP_SECRET) {
                return jsonResponse({
                    success: false,
                    error: "Setup secret is not configured"
                }, 503);
            }

            const suppliedSecret =
                request.headers.get("Authorization") || "";

            const expectedSecret = `Bearer ${env.SETUP_SECRET}`;

            if (suppliedSecret.length !== expectedSecret.length) {
                return jsonResponse({
                    success: false,
                    error: "Unauthorized"
                }, 401);
            }

            let difference = 0;

            for (let i = 0; i < expectedSecret.length; i++) {
                difference |= suppliedSecret.charCodeAt(i) ^
                    expectedSecret.charCodeAt(i);
            }

            if (difference !== 0) {
                return jsonResponse({
                    success: false,
                    error: "Unauthorized"
                }, 401);
            }

            const ownerToken = generateToken();
            const recipientToken = generateToken();

            const ownerHash = await hashToken(ownerToken);
            const recipientHash = await hashToken(recipientToken);

            try {
                const room = env.MY_DURABLE_OBJECT.getByName(ROOM_NAME);

                const created = await room.initializeParticipants(
                    ownerHash,
                    recipientHash
                );

                if (!created) {
                    return jsonResponse({
                        success: false,
                        error: "Private links have already been generated."
                    }, 409);
                }

                return jsonResponse({
                    success: true,
                    message: "Private links generated successfully.",
                    links: {
                        owner: `${url.origin}/#${ownerToken}`,
                        recipient: `${url.origin}/#${recipientToken}`
                    }
                });

            } catch (error) {
                console.error("Link generation failed:", error);

                return jsonResponse({
                    success: false,
                    error: "Unable to generate private links."
                }, 500);
            }
        }

        // Database health check.
        if (url.pathname === "/api/health" && request.method === "GET") {
            try {
                const room = env.MY_DURABLE_OBJECT.getByName(ROOM_NAME);
                const database = await room.getHealth();

                return jsonResponse({
                    success: true,
                    application: "AlwaysConnected",
                    status: "running",
                    database
                });

            } catch (error) {
                console.error(error);

                return jsonResponse({
                    success: false,
                    error: "Database initialization failed"
                }, 500);
            }
        }

        return jsonResponse({
            success: false,
            error: "API endpoint not found"
        }, 404);
    }
};
