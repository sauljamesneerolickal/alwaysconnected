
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
                    message_type TEXT NOT NULL DEFAULT 'message'
                        CHECK (message_type IN ('message', 'system')),
                    created_at INTEGER NOT NULL,
                    read_at INTEGER,
                    FOREIGN KEY (sender_id) REFERENCES participants(id),
                    FOREIGN KEY (recipient_id) REFERENCES participants(id)
                );

                CREATE TABLE IF NOT EXISTS chat_clears (
                    participant_id TEXT PRIMARY KEY,
                    cleared_at INTEGER NOT NULL,
                    FOREIGN KEY (participant_id) REFERENCES participants(id)
                );

                CREATE INDEX IF NOT EXISTS idx_messages_created_at
                ON messages(created_at);
            `);

            // Add the message type to databases created before Clear My Chat.
            const columns = sql.exec("PRAGMA table_info(messages);").toArray();
            const hasMessageType = columns.some(
                column => column.name === "message_type"
            );

            if (!hasMessageType) {
                sql.exec(`
                    ALTER TABLE messages
                    ADD COLUMN message_type TEXT NOT NULL DEFAULT 'message';
                `);
            }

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

    getMessages(role) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        return this.ctx.storage.sql.exec(`
            SELECT id, sender_id, recipient_id, content, message_type, created_at
            FROM messages
            WHERE created_at > COALESCE(
                (SELECT cleared_at FROM chat_clears WHERE participant_id = ?),
                0
            )
            AND (
                message_type = 'message'
                OR recipient_id = ?
            )
            ORDER BY created_at ASC;
        `, participantId, participantId).toArray();
    }

    getNextTimestamp() {
        const newestMessage = this.ctx.storage.sql.exec(`
            SELECT MAX(created_at) AS latest FROM messages;
        `).one();

        return Math.max(
            Date.now(),
            Number(newestMessage.latest || 0) + 1
        );
    }

    createMessage(senderId, recipientId, content, messageType = "message") {
        const message = {
            id: crypto.randomUUID(),
            sender_id: senderId,
            recipient_id: recipientId,
            content,
            message_type: messageType,
            created_at: this.getNextTimestamp()
        };

        this.ctx.storage.sql.exec(`
            INSERT INTO messages
                (id, sender_id, recipient_id, content, message_type, created_at)
            VALUES (?, ?, ?, ?, ?, ?);
        `,
            message.id,
            message.sender_id,
            message.recipient_id,
            message.content,
            message.message_type,
            message.created_at
        );

        return message;
    }

    sendMessage(role, content) {
        const senderId = getParticipant(role);

        if (!senderId) {
            throw new Error("Invalid participant");
        }

        const recipientId =
            senderId === "owner" ? "recipient" : "owner";

        return this.createMessage(senderId, recipientId, content);
    }

    clearMyChat(role) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        const clearedAt = this.getNextTimestamp();

        this.ctx.storage.sql.exec(`
            INSERT INTO chat_clears (participant_id, cleared_at)
            VALUES (?, ?)
            ON CONFLICT(participant_id) DO UPDATE SET
                cleared_at = excluded.cleared_at;
        `, participantId, clearedAt);

        const otherParticipant =
            participantId === "owner" ? "recipient" : "owner";

        return this.createMessage(
            participantId,
            otherParticipant,
            "The other person cleared their chat.",
            "system"
        );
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
                messages: this.getMessages(role)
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

        // Clear only this participant's view of the shared conversation.
        if (
            url.pathname === "/api/chat" &&
            request.method === "DELETE"
        ) {
            const notification = this.clearMyChat(role);

            this.broadcast({
                type: "message",
                message: notification
            });

            return jsonResponse({
                success: true,
                message: "Chat cleared."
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

function addCorsHeaders(request, response) {
    const origin = request.headers.get("Origin");

    const allowedOrigins = [
        "https://alwaysconnect.pages.dev",
        "http://127.0.0.1:8787",
        "http://localhost:8787"
    ];

    const headers = new Headers(response.headers);

    if (origin && allowedOrigins.includes(origin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
        headers.set(
            "Access-Control-Allow-Methods",
            "GET, POST, DELETE, OPTIONS"
        );
        headers.set(
            "Access-Control-Allow-Headers",
            "Content-Type"
        );
    }

    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
    });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        // Health check.
        if (
            url.pathname === "/api/health" &&
            request.method === "GET"
        ) {
            const room = env.MY_DURABLE_OBJECT.getByName(ROOM_NAME);
            const response = await room.fetch(request);

            return addCorsHeaders(request, response);
        }

        // Identify participant from numeric route.
        const match = url.pathname.match(
            /^\/(7560|8281)(\/.*)?$/
        );

        if (match) {
            const role = match[1] === "7560"
                ? "owner"
                : "recipient";

            const remainingPath = match[2] || "/";

            if (remainingPath.startsWith("/api/")) {
                const room = env.MY_DURABLE_OBJECT.getByName(
                    ROOM_NAME
                );

                const internalUrl = new URL(request.url);
                internalUrl.pathname = remainingPath;
                internalUrl.searchParams.set("role", role);

                // Handle browser CORS preflight requests.
                if (request.method === "OPTIONS") {
                    return addCorsHeaders(
                        request,
                        new Response(null, { status: 204 })
                    );
                }

                const response = await room.fetch(
                    new Request(internalUrl, request)
                );

                // WebSocket upgrades must be returned unchanged.
                if (remainingPath === "/api/ws") {
                    return response;
                }

                return addCorsHeaders(request, response);
            }

            if (remainingPath === "/") {
                return env.ASSETS.fetch(
                    new Request(new URL("/", url), request)
                );
            }

            return new Response("Not Found", { status: 404 });
        }

        return env.ASSETS.fetch(request);
    }
};
