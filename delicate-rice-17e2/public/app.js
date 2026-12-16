
(() => {
    const path = window.location.pathname;

    const role = path === "/7560"
        ? "owner"
        : path === "/8281"
            ? "recipient"
            : null;

    const workerBase =
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1"
            ? window.location.origin
            : "https://alwaysconnected.alwaysconnected.workers.dev";

    const apiBase = `${workerBase}${path}/api`;

    const conversation = document.querySelector(".conversation");
    const form = document.querySelector(".message-form");
    const input = form?.querySelector("input");
    const sendButton = form?.querySelector("button");
    const connectionText = document.querySelector(".connection span:last-child");
    const statusDot = document.querySelector(".status-dot");

    if (!role || !conversation || !form || !input) {
        console.error("Chat page or participant route is invalid.");
        return;
    }

    const messagesContainer = document.createElement("div");
    messagesContainer.className = "messages-container";

    const feedback = document.createElement("p");
    feedback.className = "chat-feedback";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");

    conversation.innerHTML = "";

    conversation.appendChild(messagesContainer);
    conversation.appendChild(feedback);

    const clearButton = document.createElement("button");

    clearButton.type = "button";
    clearButton.className = "clear-chat";
    clearButton.textContent = "Clear My Chat";
    clearButton.title = "Clear your chat history";
    clearButton.setAttribute("aria-label", "Clear My Chat");

    clearButton.addEventListener(
        "click",
        clearMyChat
    );

    const toolbar = document.createElement("div");
    toolbar.className = "conversation-toolbar";
    toolbar.appendChild(clearButton);

    const chatHeader = document.querySelector(".chat-header");
    const connection = document.querySelector(".connection");
    if (chatHeader && connection) {
        chatHeader.insertBefore(toolbar, connection);
    } else {
        conversation.insertBefore(toolbar, conversation.firstChild);
    }

    let socket;
    let reconnectTimer;
    let manuallyClosed = false;
    let hasConnectedOnce = false;
    const renderedIds = new Set();
    let feedbackTimer;
    let lastRenderedSender = null;
    let lastClearedAt = 0;
    let loadGeneration = 0;

    function showFeedback(message, type = "info", persistent = false) {
        clearTimeout(feedbackTimer);
        feedback.textContent = message;
        feedback.dataset.type = type;
        feedback.classList.add("is-visible");

        if (!persistent) {
            feedbackTimer = setTimeout(() => {
                feedback.classList.remove("is-visible");
            }, 4500);
        }
    }

    function hideFeedback() {
        clearTimeout(feedbackTimer);
        feedback.classList.remove("is-visible");
    }

    function setConnectionStatus(connected, text) {
        if (connectionText) {
            connectionText.textContent = text;
        }

        if (statusDot) {
            statusDot.style.background = connected
                ? "#28a745"
                : "#f0ad4e";
        }
    }

    function formatTime(timestamp) {
        return new Date(timestamp).toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit"
        });
    }

    function renderMessage(message) {
        if (!message || renderedIds.has(message.id)) return;
        if ((message.created_at ?? 0) <= lastClearedAt) return;

        renderedIds.add(message.id);

        const isSent = message.sender_id === role;

        const wrapper = document.createElement("div");
        wrapper.className = `message ${isSent ? "sent" : "received"}`;
        if (lastRenderedSender && lastRenderedSender !== message.sender_id) {
            wrapper.classList.add("sender-change");
        }
        wrapper.dataset.messageId = message.id;
        wrapper.dataset.createdAt = String(message.created_at ?? 0);
        wrapper.dataset.senderId = message.sender_id;

        const bubble = document.createElement("div");
        bubble.className = "bubble";

        const content = document.createElement("div");
        content.textContent = message.content;

        const timestamp = document.createElement("span");
        timestamp.className = "timestamp";
        timestamp.textContent = formatTime(message.created_at);

        bubble.append(content, timestamp);
        wrapper.appendChild(bubble);
        messagesContainer.appendChild(wrapper);
        lastRenderedSender = message.sender_id;

        conversation.scrollTop = conversation.scrollHeight;
    }

    function renderSystemNotification(notification) {
        if (!notification || renderedIds.has(notification.id)) return;
        if (notification.recipient_id && notification.recipient_id !== role) {
            return;
        }
        if ((notification.created_at ?? 0) <= lastClearedAt) return;

        renderedIds.add(notification.id);

        const wrapper = document.createElement("div");
        wrapper.className = "system-notification";
        wrapper.dataset.messageId = notification.id;
        wrapper.dataset.createdAt = String(notification.created_at ?? 0);
        wrapper.setAttribute("role", "status");

        const pill = document.createElement("div");
        pill.className = "system-notification-pill";

        const text = document.createElement("span");
        text.className = "system-notification-text";
        text.textContent = notification.content;

        const timestamp = document.createElement("span");
        timestamp.className = "system-notification-time";
        timestamp.textContent = formatTime(notification.created_at);

        pill.append(text, timestamp);
        wrapper.appendChild(pill);
        messagesContainer.appendChild(wrapper);
        lastRenderedSender = null;

        conversation.scrollTop = conversation.scrollHeight;
    }

    function renderTimelineItem(item) {
        if (item.type === "system") {
            renderSystemNotification(item);
            return;
        }

        renderMessage(item);
    }

    function clearLocalView(clearedAt = 0, resetWatermark = false) {
        if (clearedAt > 0) {
            const cutoff = Math.max(lastClearedAt, clearedAt);

            for (const element of Array.from(messagesContainer.children)) {
                const createdAt = Number(element.dataset.createdAt || 0);
                if (createdAt <= cutoff) {
                    if (element.dataset.messageId) {
                        renderedIds.delete(element.dataset.messageId);
                    }
                    element.remove();
                }
            }

            lastClearedAt = resetWatermark ? 0 : cutoff;

            const lastElement = messagesContainer.lastElementChild;
            lastRenderedSender = lastElement?.dataset.senderId || null;
        } else {
            messagesContainer.innerHTML = "";
            renderedIds.clear();
            lastRenderedSender = null;
            if (resetWatermark) {
                lastClearedAt = 0;
            }
        }

        hideFeedback();
    }

    async function loadMessages() {
        const currentGeneration = ++loadGeneration;

        messagesContainer.innerHTML = `
            <div class="message-loader" role="status">
                <span class="loader-dot"></span>
                Loading messages…
            </div>
        `;

        try {
            const response = await fetch(`${apiBase}/messages`);

            if (!response.ok) {
                throw new Error("Unable to load messages.");
            }

            const data = await response.json();

            if (currentGeneration !== loadGeneration) return;

            lastClearedAt = data.clearedAt || 0;
            messagesContainer.innerHTML = "";
            renderedIds.clear();
            lastRenderedSender = null;

            data.messages.forEach(renderTimelineItem);

            conversation.scrollTop = conversation.scrollHeight;
            hideFeedback();
        } catch (error) {
            if (currentGeneration !== loadGeneration) return;

            console.error(error);
            setConnectionStatus(false, "Unable to load messages");
            messagesContainer.innerHTML = "";
            showFeedback(
                "Messages could not be loaded. Check your connection and refresh.",
                "error",
                true
            );
        }
    }

    async function sendMessage(event) {
        event.preventDefault();

        const content = input.value.trim();

        if (!content || content.length > 2000) return;

        input.disabled = true;
        if (sendButton) sendButton.disabled = true;
        showFeedback("Sending message…", "info", true);

        try {
            const response = await fetch(`${apiBase}/messages`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ content })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Message sending failed.");
            }

            renderMessage(data.message);
            input.value = "";
            showFeedback("Message sent.", "success");
        } catch (error) {
            console.error(error);
            showFeedback(
                "Message could not be sent. Please try again.",
                "error"
            );
        } finally {
            input.disabled = false;
            if (sendButton) sendButton.disabled = false;
            input.focus();
        }
    }

    async function clearMyChat() {
        clearButton.disabled = true;
        loadGeneration += 1;

        try {
            const response = await fetch(
                `${apiBase}/chat/clear`,
                { method: "POST" }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Unable to clear chat.");
            }

            clearLocalView(
                data.clearedAt || Date.now(),
                Boolean(data.fullyCleared)
            );
        } catch (error) {
            console.error(error);
            showFeedback("Unable to clear chat. Please try again.", "error");
        } finally {
            clearButton.disabled = false;
        }
    }

    function connectWebSocket() {
        clearTimeout(reconnectTimer);

        const wsUrl = new URL(`${apiBase}/ws`);
        wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";

        socket = new WebSocket(wsUrl.toString());

        socket.addEventListener("open", () => {
            setConnectionStatus(true, "Connected");
            if (hasConnectedOnce) {
                loadMessages();
            }
            hasConnectedOnce = true;
        });

        socket.addEventListener("message", event => {
            try {
                const data = JSON.parse(event.data);

                if (data.type === "message" && data.message) {
                    renderMessage(data.message);
                }

                if (
                    data.type === "system_notification" &&
                    data.notification
                ) {
                    renderSystemNotification(data.notification);
                }

                if (data.type === "chat_cleared") {
                    loadGeneration += 1;
                    clearLocalView(
                        data.clearedAt || 0,
                        Boolean(data.mutual)
                    );
                }

            } catch (error) {
                console.error("Invalid WebSocket message", error);
            }
        });

        socket.addEventListener("close", () => {
            setConnectionStatus(false, "Reconnecting...");
            if (!manuallyClosed) {
                reconnectTimer = setTimeout(
                    connectWebSocket,
                    3000
                );
            }
        });

        socket.addEventListener("error", () => {
            setConnectionStatus(false, "Connection issue");
        });
    }

    form.addEventListener("submit", sendMessage);

    window.addEventListener("beforeunload", () => {
        manuallyClosed = true;
        clearTimeout(reconnectTimer);
        if (socket) socket.close();
    });

    loadMessages();
    connectWebSocket();
})();
