
import { DurableObject } from "cloudflare:workers";

const ROOM_NAME = "alwaysconnected";

function jsonResponse(data, status = 200) {
    return Response.json(data, {
        status,
        headers: {
            "Cache-Control": "no-store"
        }
    });
}

function getParticipant(role) {
    if (role === "owner") return "owner";
    if (role === "recipient") return "recipient";
    return null;
}

export class MyDurableObject extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);

        this.ctx.blockConcurrencyWhile(async () => {
            const sql = this.ctx.storage.sql;

            // Create tables only if they do not already exist.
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

            // Initialize participants if they do not already exist.
            // Existing participant records are preserved.
            const now = Date.now();

            sql.exec(`
                INSERT OR IGNORE INTO participants
                    (id, role, token_hash, active, created_at)
                VALUES (?, ?, ?, 1, ?);
            `,
                "owner",
                "owner",
                crypto.randomUUID(),
                now
            );

            sql.exec(`
                INSERT OR IGNORE INTO participants
                    (id, role, token_hash, active, created_at)
                VALUES (?, ?, ?, 1, ?);
            `,
                "recipient",
                "recipient",
                crypto.randomUUID(),
                now
            );
        });
    }

    getMessages() {
        return this.ctx.storage.sql.exec(`
            SELECT id, sender_id, recipient_id, content, created_at
            FROM messages
            ORDER BY created_at ASC;
        `).toArray();
    }

    sendMessage(role, content) {
        const senderId = getParticipant(role);

        if (!senderId) {
            throw new Error("Invalid participant");
        }

        const recipientId =
            senderId === "owner" ? "recipient" : "owner";

        const message = {
            id: crypto.randomUUID(),
            sender_id: senderId,
            recipient_id: recipientId,
            content,
            created_at: Date.now()
        };

        this.ctx.storage.sql.exec(`
            INSERT INTO messages
                (id, sender_id, recipient_id, content, created_at)
            VALUES (?, ?, ?, ?, ?);
        `,
            message.id,
            message.sender_id,
            message.recipient_id,
            message.content,
            message.created_at
        );

        return message;
    }

    deleteReceivedMessage(role, messageId) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        const result = this.ctx.storage.sql.exec(`
            DELETE FROM messages
            WHERE id = ?
            AND recipient_id = ?;
        `, messageId, participantId);

        return result.rowsWritten > 0;
    }

    deleteAllReceivedMessages(role) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        const sql = this.ctx.storage.sql;

        const messages = sql.exec(`
            SELECT id FROM messages
            WHERE recipient_id = ?;
        `, participantId).toArray();

        sql.exec(`
            DELETE FROM messages
            WHERE recipient_id = ?;
        `, participantId);

        return messages.map(message => message.id);
    }

    broadcast(data) {
        const payload = JSON.stringify(data);

        for (const socket of this.ctx.getWebSockets()) {
            try {
                socket.send(payload);
            } catch (error) {
                console.error("WebSocket broadcast failed:", error);
            }
        }
    }

    async fetch(request) {
        const url = new URL(request.url);

        // Health check does not require a participant.
        if (url.pathname === "/api/health") {
            const count = this.ctx.storage.sql.exec(`
                SELECT COUNT(*) AS total FROM messages;
            `).one();

            return jsonResponse({
                success: true,
                application: "AlwaysConnected",
                database: "connected",
                messageCount: count.total
            });
        }

        const role = url.searchParams.get("role");

        if (!getParticipant(role)) {
            return jsonResponse({
                success: false,
                error: "Invalid participant"
            }, 403);
        }

        // Retrieve conversation history.
        if (
            url.pathname === "/api/messages" &&
            request.method === "GET"
        ) {
            return jsonResponse({
                success: true,
                messages: this.getMessages()
            });
        }

        // Send a message.
        if (
            url.pathname === "/api/messages" &&
            request.method === "POST"
        ) {
            try {
                const body = await request.json();

                const content =
                    typeof body.content === "string"
                        ? body.content.trim()
                        : "";

                if (!content || content.length > 2000) {
                    return jsonResponse({
                        success: false,
                        error: "Message must contain 1–2000 characters."
                    }, 400);
                }

                const message = this.sendMessage(role, content);

                this.broadcast({
                    type: "message",
                    message
                });

                return jsonResponse({
                    success: true,
                    message
                }, 201);

            } catch (error) {
                console.error("Message sending failed:", error);

                return jsonResponse({
                    success: false,
                    error: "Unable to send message."
                }, 400);
            }
        }

        // Clear all messages received by this participant.
        if (
            url.pathname === "/api/messages/received" &&
            request.method === "DELETE"
        ) {
            const deletedIds = this.deleteAllReceivedMessages(role);

            for (const id of deletedIds) {
                this.broadcast({
                    type: "deleted",
                    id
                });
            }

            return jsonResponse({
                success: true,
                deletedCount: deletedIds.length
            });
        }

        // Delete only messages received by this participant.
        if (
            url.pathname.startsWith("/api/messages/") &&
            request.method === "DELETE"
        ) {
            const messageId =
                decodeURIComponent(url.pathname.split("/").pop());

            if (!messageId || messageId.length > 100) {
                return jsonResponse({
                    success: false,
                    error: "Invalid message ID."
                }, 400);
            }

            const deleted = this.deleteReceivedMessage(
                role,
                messageId
            );

            if (!deleted) {
                return jsonResponse({
                    success: false,
                    error: "Message not found or cannot be deleted."
                }, 404);
            }

            this.broadcast({
                type: "deleted",
                id: messageId
            });

            return jsonResponse({
                success: true,
                message: "Message deleted."
            });
        }

        // Establish a real-time WebSocket connection.
        if (url.pathname === "/api/ws") {
            if (
                request.headers.get("Upgrade")?.toLowerCase() !==
                "websocket"
            ) {
                return jsonResponse({
                    success: false,
                    error: "WebSocket upgrade required."
                }, 426);
            }

            const pair = new WebSocketPair();
            const client = pair[0];
            const server = pair[1];

            this.ctx.acceptWebSocket(server);

            return new Response(null, {
                status: 101,
                webSocket: client
            });
        }

        return jsonResponse({
            success: false,
            error: "API endpoint not found."
        }, 404);
    }

    webSocketMessage() {
        // Chat messages are handled through the HTTP API.
    }

    webSocketClose() {
        // Cloudflare manages closed WebSocket connections.
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        // Direct health-check access.
        if (
            url.pathname === "/api/health" &&
            request.method === "GET"
        ) {
            const room = env.MY_DURABLE_OBJECT.getByName(ROOM_NAME);
            return room.fetch(request);
        }

        // Determine participant using the numeric URL.
        const match = url.pathname.match(
            /^\/(7560|8281)(\/.*)?$/
        );

        if (match) {
            const role = match[1] === "7560"
                ? "owner"
                : "recipient";

            const remainingPath = match[2] || "/";

            // Route participant API requests.
            if (remainingPath.startsWith("/api/")) {
                const internalUrl = new URL(request.url);

                internalUrl.pathname = remainingPath;
                internalUrl.searchParams.set("role", role);

                const room = env.MY_DURABLE_OBJECT.getByName(
                    ROOM_NAME
                );

                return room.fetch(
                    new Request(internalUrl, request)
                );
            }

            // Serve index.html for the numeric participant route.
            if (remainingPath === "/") {
                const assetUrl = new URL("/", url);

                return env.ASSETS.fetch(
                    new Request(assetUrl, request)
                );
            }

            return new Response("Not Found", {
                status: 404
            });
        }

        // Serve static assets such as CSS, JavaScript and favicon.
        return env.ASSETS.fetch(request);
    }
};
