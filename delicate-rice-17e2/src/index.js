
import { DurableObject } from "cloudflare:workers";

/**
 * AlwaysConnected - Main Worker
 *
 * Routes API requests to the chat Durable Object.
 */

const ROOM_NAME = "alwaysconnected";

export class MyDurableObject extends DurableObject {

    constructor(ctx, env) {
        super(ctx, env);

        // Initialize the SQLite database before handling requests.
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

    /**
     * Check database initialization.
     */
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
}

/**
 * Main Cloudflare Worker.
 */
export default {
    async fetch(request, env) {

        const url = new URL(request.url);

        // Database health check.
        if (url.pathname === "/api/health" && request.method === "GET") {

            try {
                const room = env.MY_DURABLE_OBJECT.getByName(ROOM_NAME);
                const database = await room.getHealth();

                return Response.json({
                    success: true,
                    application: "AlwaysConnected",
                    status: "running",
                    database
                });

            } catch (error) {
                console.error("Health check failed:", error);

                return Response.json({
                    success: false,
                    error: "Database initialization failed"
                }, { status: 500 });
            }
        }

        return Response.json({
            success: false,
            error: "API endpoint not found"
        }, { status: 404 });
    }
};
