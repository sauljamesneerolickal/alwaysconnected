
import { DurableObject } from "cloudflare:workers";

const ROOM_NAME = "alwaysconnected";
const AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const AI_MAX_HISTORY = 20;
const AI_MAX_MESSAGE_LENGTH = 2000;
const AI_SYSTEM_PROMPT =
    "You are AlwaysConnect.ai, a helpful, concise, and clear AI assistant. " +
    "Respond directly and accurately. Never claim access to private conversations or external user accounts.";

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

                CREATE TABLE IF NOT EXISTS participant_state (
                    participant_id TEXT PRIMARY KEY,
                    cleared_at INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (participant_id) REFERENCES participants(id)
                );

                CREATE TABLE IF NOT EXISTS system_notifications (
                    id TEXT PRIMARY KEY,
                    recipient_id TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (recipient_id) REFERENCES participants(id)
                );

                CREATE INDEX IF NOT EXISTS idx_system_notifications_recipient_created
                ON system_notifications(recipient_id, created_at);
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

            sql.exec(`
                INSERT OR IGNORE INTO participant_state
                    (participant_id, cleared_at)
                VALUES (?, 0);
            `, "owner");

            sql.exec(`
                INSERT OR IGNORE INTO participant_state
                    (participant_id, cleared_at)
                VALUES (?, 0);
            `, "recipient");

            const latest = sql.exec(`
                SELECT MAX(ts) AS max_ts FROM (
                    SELECT COALESCE(MAX(created_at), 0) AS ts FROM messages
                    UNION ALL
                    SELECT COALESCE(MAX(created_at), 0) AS ts FROM system_notifications
                    UNION ALL
                    SELECT COALESCE(MAX(cleared_at), 0) AS ts FROM participant_state
                );
            `).one();

            this.lastTimestamp = latest?.max_ts ?? 0;
        });
    }

    nextTimestamp() {
        const now = Date.now();
        this.lastTimestamp = Math.max(now, this.lastTimestamp + 1);
        return this.lastTimestamp;
    }

    getParticipantClearedAt(participantId) {
        const row = this.ctx.storage.sql.exec(`
            SELECT cleared_at
            FROM participant_state
            WHERE participant_id = ?;
        `, participantId).toArray()[0];

        return row ? row.cleared_at : 0;
    }

    getMessages(role) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        const clearedAt = this.getParticipantClearedAt(participantId);

        const items = this.ctx.storage.sql.exec(`
            SELECT
                id,
                sender_id,
                recipient_id,
                content,
                created_at,
                'message' AS type,
                0 AS sort_kind,
                rowid AS sort_rowid
            FROM messages
            WHERE created_at > ?
            UNION ALL
            SELECT
                id,
                NULL AS sender_id,
                recipient_id,
                content,
                created_at,
                'system' AS type,
                1 AS sort_kind,
                rowid AS sort_rowid
            FROM system_notifications
            WHERE recipient_id = ?
              AND created_at > ?
            ORDER BY created_at ASC, sort_kind ASC, sort_rowid ASC;
        `, clearedAt, participantId, clearedAt).toArray();

        return {
            clearedAt,
            messages: items.map(({ sort_kind, sort_rowid, ...item }) => item)
        };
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
            type: "message",
            sender_id: senderId,
            recipient_id: recipientId,
            content,
            created_at: this.nextTimestamp()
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

    clearChat(role) {
        const participantId = getParticipant(role);

        if (!participantId) {
            throw new Error("Invalid participant");
        }

        const otherParticipantId =
            participantId === "owner" ? "recipient" : "owner";

        const clearedAt = this.nextTimestamp();
        const sql = this.ctx.storage.sql;

        let outcome = null;

        this.ctx.storage.transactionSync(() => {
            sql.exec(`
                INSERT INTO participant_state (participant_id, cleared_at)
                VALUES (?, ?)
                ON CONFLICT(participant_id) DO UPDATE SET
                    cleared_at = excluded.cleared_at;
            `, participantId, clearedAt);

            const states = sql.exec(`
                SELECT participant_id, cleared_at
                FROM participant_state
                WHERE participant_id IN ('owner', 'recipient');
            `).toArray();

            const stateMap = new Map(
                states.map(row => [row.participant_id, row.cleared_at])
            );

            const ownerClearedAt = stateMap.get("owner") || 0;
            const recipientClearedAt = stateMap.get("recipient") || 0;

            if (ownerClearedAt > 0 && recipientClearedAt > 0) {
                const mutualCutoff = Math.min(
                    ownerClearedAt,
                    recipientClearedAt
                );

                // Permanently delete messages cleared by both participants.
                sql.exec(`
                    DELETE FROM messages
                    WHERE created_at <= ?;
                `, mutualCutoff);

                // Delete system notifications already cleared by their recipient.
                sql.exec(`
                    DELETE FROM system_notifications
                    WHERE (recipient_id = 'owner' AND created_at <= ?)
                       OR (recipient_id = 'recipient' AND created_at <= ?);
                `, ownerClearedAt, recipientClearedAt);

                const remaining = sql.exec(`
                    SELECT COUNT(*) AS total FROM messages;
                `).one();

                if ((remaining?.total || 0) === 0) {
                    sql.exec(`
                        DELETE FROM system_notifications;
                    `);

                    sql.exec(`
                        UPDATE participant_state
                        SET cleared_at = 0
                        WHERE participant_id IN ('owner', 'recipient');
                    `);

                    outcome = {
                        clearedAt,
                        mutual: true,
                        fullyCleared: true,
                        otherParticipantId,
                        notification: null
                    };
                    return;
                }

                // New messages exist that only the current participant cleared;
                // reset the other participant's clear watermark and notify them.
                sql.exec(`
                    UPDATE participant_state
                    SET cleared_at = 0
                    WHERE participant_id = ?;
                `, otherParticipantId);

                const notification = {
                    id: crypto.randomUUID(),
                    type: "system",
                    sender_id: null,
                    recipient_id: otherParticipantId,
                    content: "The other person cleared their chat.",
                    created_at: this.nextTimestamp()
                };

                sql.exec(`
                    INSERT INTO system_notifications
                        (id, recipient_id, content, created_at)
                    VALUES (?, ?, ?, ?);
                `,
                    notification.id,
                    notification.recipient_id,
                    notification.content,
                    notification.created_at
                );

                outcome = {
                    clearedAt,
                    mutual: true,
                    fullyCleared: false,
                    otherParticipantId,
                    notification
                };
                return;
            }

            // Only one participant has cleared so far: preserve all messages
            // and notify the other participant.
            const notification = {
                id: crypto.randomUUID(),
                type: "system",
                sender_id: null,
                recipient_id: otherParticipantId,
                content: "The other person cleared their chat.",
                created_at: this.nextTimestamp()
            };

            sql.exec(`
                INSERT INTO system_notifications
                    (id, recipient_id, content, created_at)
                VALUES (?, ?, ?, ?);
            `,
                notification.id,
                notification.recipient_id,
                notification.content,
                notification.created_at
            );

            outcome = {
                clearedAt,
                mutual: false,
                fullyCleared: false,
                otherParticipantId,
                notification
            };
        });

        return outcome;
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

    broadcastTo(targetRole, data) {
        const payload = JSON.stringify(data);

        for (const socket of this.ctx.getWebSockets(targetRole)) {
            try {
                socket.send(payload);
            } catch (error) {
                console.error("WebSocket targeted broadcast failed:", error);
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

        // Retrieve conversation history visible to this participant.
        if (
            url.pathname === "/api/messages" &&
            request.method === "GET"
        ) {
            const { clearedAt, messages } = this.getMessages(role);

            return jsonResponse({
                success: true,
                clearedAt,
                messages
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

        // Clear this participant's own chat view; permanently delete shared
        // records once both participants have cleared.
        if (
            url.pathname === "/api/chat/clear" &&
            request.method === "POST"
        ) {
            const {
                clearedAt,
                mutual,
                fullyCleared,
                otherParticipantId,
                notification
            } = this.clearChat(role);

            if (fullyCleared) {
                this.broadcast({
                    type: "chat_cleared",
                    clearedAt,
                    mutual: true
                });
            } else {
                this.broadcastTo(role, {
                    type: "chat_cleared",
                    clearedAt,
                    mutual
                });

                if (notification) {
                    this.broadcastTo(otherParticipantId, {
                        type: "system_notification",
                        notification
                    });
                }
            }

            return jsonResponse({
                success: true,
                clearedAt,
                mutual,
                fullyCleared
            });
        }

        // Establish a real-time WebSocket connection tagged by participant role.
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

            this.ctx.acceptWebSocket(server, [role]);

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

function sanitizeAiMessages(rawMessages) {
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
        return null;
    }

    const trimmedHistory = rawMessages.slice(-AI_MAX_HISTORY);
    const sanitized = [];

    for (const entry of trimmedHistory) {
        if (!entry || typeof entry !== "object") {
            return null;
        }

        const role = entry.role;
        if (role !== "user" && role !== "assistant") {
            return null;
        }

        if (typeof entry.content !== "string") {
            return null;
        }

        const content = entry.content.trim();
        if (!content || content.length > AI_MAX_MESSAGE_LENGTH) {
            return null;
        }

        sanitized.push({ role, content });
    }

    if (
        sanitized.length === 0 ||
        sanitized[sanitized.length - 1].role !== "user"
    ) {
        return null;
    }

    return sanitized;
}

function extractAiReply(aiResult) {
    if (!aiResult || typeof aiResult !== "object") {
        return "";
    }

    if (typeof aiResult.response === "string") {
        return aiResult.response.trim();
    }

    const choiceContent = aiResult.choices?.[0]?.message?.content;
    if (typeof choiceContent === "string") {
        return choiceContent.trim();
    }

    return "";
}

async function handleAiChat(request, env) {
    if (!env.AI) {
        return jsonResponse({
            success: false,
            error: "Workers AI binding is not configured."
        }, 503);
    }

    let body;
    try {
        body = await request.json();
    } catch {
        return jsonResponse({
            success: false,
            error: "Invalid JSON request body."
        }, 400);
    }

    const rawMessages = Array.isArray(body?.messages)
        ? body.messages
        : typeof body?.message === "string"
            ? [{ role: "user", content: body.message }]
            : null;

    const messages = sanitizeAiMessages(rawMessages);
    if (!messages) {
        return jsonResponse({
            success: false,
            error: "Provide 1–20 non-empty user/assistant messages (up to 2000 characters each), ending with a user message."
        }, 400);
    }

    try {
        const aiResult = await env.AI.run(AI_MODEL, {
            messages: [
                { role: "system", content: AI_SYSTEM_PROMPT },
                ...messages
            ],
            max_tokens: 1024
        });

        const reply = extractAiReply(aiResult);
        if (!reply) {
            return jsonResponse({
                success: false,
                error: "AI service returned an empty response."
            }, 502);
        }

        return jsonResponse({
            success: true,
            reply,
            model: AI_MODEL
        });
    } catch (error) {
        console.error("Workers AI request failed:", error?.message || error);

        const msg = String(error?.message || "");
        const isQuotaOrRateLimit = /rate|quota|limit|429|neurons/i.test(msg);

        return jsonResponse({
            success: false,
            error: isQuotaOrRateLimit
                ? "AI usage limit or rate limit reached. Please try again later."
                : "Unable to generate AI response right now."
        }, isQuotaOrRateLimit ? 429 : 502);
    }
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

        // AlwaysConnect.ai live chat endpoint powered by Cloudflare Workers AI.
        if (url.pathname === "/api/ai/chat") {
            if (request.method === "OPTIONS") {
                return addCorsHeaders(
                    request,
                    new Response(null, { status: 204 })
                );
            }

            if (request.method === "POST") {
                const response = await handleAiChat(request, env);
                return addCorsHeaders(request, response);
            }

            return addCorsHeaders(
                request,
                jsonResponse({
                    success: false,
                    error: "Method not allowed."
                }, 405)
            );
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
                    new Request(new URL("/chat", url), request)
                );
            }

            return new Response("Not Found", { status: 404 });
        }

        // The public homepage and unknown paths serve AlwaysConnect.ai (index.html).
        // Participant routes above retain their dedicated chat interface (chat.html).
        if (url.pathname === "/") {
            return env.ASSETS.fetch(request);
        }

        const assetResponse = await env.ASSETS.fetch(request);

        if (assetResponse.status !== 404) {
            return assetResponse;
        }

        return env.ASSETS.fetch(
            new Request(new URL("/", url), request)
        );
    }
};
