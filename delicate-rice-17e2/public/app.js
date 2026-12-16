
(() => {
    const path = window.location.pathname;

    const role = path === "/7560"
        ? "owner"
        : path === "/8281"
            ? "recipient"
            : null;

    const workerBase =
        "https://alwaysconnected.alwaysconnected.workers.dev";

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

    conversation.innerHTML = `
        <div class="welcome-message">
            <h2>Always connected.</h2>
            <p>Your conversation is ready.</p>
        </div>
        <div class="date-divider"><span>Conversation</span></div>
    `;

    conversation.appendChild(messagesContainer);
    conversation.appendChild(feedback);

    const clearButton = document.createElement("button");

    clearButton.type = "button";
    clearButton.className = "clear-received";
    clearButton.innerHTML = "<span aria-hidden=\"true\">⌫</span> Clear received";
    clearButton.title = "Delete all messages you received";
    clearButton.setAttribute("aria-label", "Clear all received messages");

    clearButton.addEventListener(
        "click",
        clearReceivedMessages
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
    const renderedIds = new Set();
    let feedbackTimer;
    let lastRenderedSender = null;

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
        if (renderedIds.has(message.id)) return;

        renderedIds.add(message.id);

        const isSent = message.sender_id === role;

        const wrapper = document.createElement("div");
        wrapper.className = `message ${isSent ? "sent" : "received"}`;
        if (lastRenderedSender && lastRenderedSender !== message.sender_id) {
            wrapper.classList.add("sender-change");
        }
        wrapper.dataset.messageId = message.id;

        const bubble = document.createElement("div");
        bubble.className = "bubble";

        const content = document.createElement("div");
        content.textContent = message.content;

        const timestamp = document.createElement("span");
        timestamp.className = "timestamp";
        timestamp.textContent = formatTime(message.created_at);

        bubble.append(content, timestamp);

        // Only the participant who received this message can delete it.
        if (message.recipient_id === role) {
            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "message-delete";
            deleteButton.innerHTML = "<span aria-hidden=\"true\">×</span> Delete";
            deleteButton.setAttribute("aria-label", "Delete received message");
            deleteButton.addEventListener("click", () => {
                deleteMessage(message.id);
            });

            bubble.appendChild(deleteButton);
        }

        wrapper.appendChild(bubble);
        messagesContainer.appendChild(wrapper);
        lastRenderedSender = message.sender_id;

        conversation.scrollTop = conversation.scrollHeight;
    }

    function removeMessage(messageId) {
        const element = messagesContainer.querySelector(
            `[data-message-id="${CSS.escape(messageId)}"]`
        );

        if (element) element.remove();

        renderedIds.delete(messageId);
    }

    async function loadMessages() {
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

            messagesContainer.innerHTML = "";
            renderedIds.clear();
            lastRenderedSender = null;

            data.messages.forEach(renderMessage);

            conversation.scrollTop = conversation.scrollHeight;
            hideFeedback();
        } catch (error) {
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

    async function deleteMessage(messageId) {
        try {
            const response = await fetch(
                `${apiBase}/messages/${encodeURIComponent(messageId)}`,
                { method: "DELETE" }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Unable to delete message.");
            }

            removeMessage(messageId);
            showFeedback("Message deleted.", "success");
        } catch (error) {
            console.error(error);
            showFeedback("Unable to delete this message.", "error");
        }
    }

    async function clearReceivedMessages() {
        try {
            const response = await fetch(
                `${apiBase}/messages/received`,
                { method: "DELETE" }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Unable to clear messages.");
            }

            // Remove all received messages from this screen.
            document.querySelectorAll(
                ".message.received"
            ).forEach(element => {
                element.remove();
            });

            renderedIds.clear();

            // Reload remaining messages (the ones you sent).
            await loadMessages();
            showFeedback("Received messages cleared.", "success");

        } catch (error) {
            console.error(error);
            showFeedback("Unable to clear received messages.", "error");
        }
    }

    function connectWebSocket() {
        clearTimeout(reconnectTimer);

        const protocol = location.protocol === "https:"
            ? "wss:"
            : "ws:";

        const wsUrl = new URL(`${apiBase}/ws`);
        wsUrl.protocol = "wss:";

        socket = new WebSocket(wsUrl.toString());

        socket.addEventListener("open", () => {
            setConnectionStatus(true, "Connected");
        });

        socket.addEventListener("message", event => {
            try {
                const data = JSON.parse(event.data);

                if (data.type === "message") {
                    renderMessage(data.message);
                }

                if (data.type === "deleted") {
                    removeMessage(data.id);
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
