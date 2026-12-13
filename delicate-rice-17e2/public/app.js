
(() => {
    const path = window.location.pathname;

    const role = path === "/7560"
        ? "owner"
        : path === "/8281"
            ? "recipient"
            : null;

    const apiBase = `${path}/api`;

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

    conversation.innerHTML = `
        <div class="welcome-message">
            <div class="welcome-icon">♡</div>
            <h2>You're connected.</h2>
            <p>A little place for us to stay in touch.</p>
        </div>
        <div class="date-divider"><span>Conversation</span></div>
    `;

    conversation.appendChild(messagesContainer);

    const clearButton = document.createElement("button");

    clearButton.type = "button";
    clearButton.className = "clear-received";
    clearButton.textContent = "Clear all received messages";
    clearButton.title = "Delete all messages you received";

    clearButton.addEventListener(
        "click",
        clearReceivedMessages
    );

    const toolbar = document.createElement("div");
    toolbar.className = "conversation-toolbar";
    toolbar.appendChild(clearButton);

    const chatContainer = document.querySelector(".chat-container");
    const chatHeader = document.querySelector(".chat-header");
    if (chatContainer && chatHeader) {
        chatContainer.insertBefore(toolbar, chatHeader);
    } else {
        conversation.insertBefore(toolbar, conversation.firstChild);
    }

    let socket;
    let reconnectTimer;
    let manuallyClosed = false;
    const renderedIds = new Set();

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
            deleteButton.textContent = "Delete";
            deleteButton.addEventListener("click", () => {
                deleteMessage(message.id);
            });

            bubble.appendChild(deleteButton);
        }

        wrapper.appendChild(bubble);
        messagesContainer.appendChild(wrapper);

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
        try {
            const response = await fetch(`${apiBase}/messages`);

            if (!response.ok) {
                throw new Error("Unable to load messages.");
            }

            const data = await response.json();

            messagesContainer.innerHTML = "";
            renderedIds.clear();

            data.messages.forEach(renderMessage);

            conversation.scrollTop = conversation.scrollHeight;
        } catch (error) {
            console.error(error);
            setConnectionStatus(false, "Unable to load messages");
        }
    }

    async function sendMessage(event) {
        event.preventDefault();

        const content = input.value.trim();

        if (!content || content.length > 2000) return;

        input.disabled = true;
        if (sendButton) sendButton.disabled = true;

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
        } catch (error) {
            console.error(error);
            alert("Message could not be sent. Please try again.");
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
        } catch (error) {
            console.error(error);
            alert("Unable to delete this message.");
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

        } catch (error) {
            console.error(error);
            alert("Unable to clear received messages.");
        }
    }

    function connectWebSocket() {
        clearTimeout(reconnectTimer);

        const protocol = location.protocol === "https:"
            ? "wss:"
            : "ws:";

        socket = new WebSocket(
            `${protocol}//${location.host}${apiBase}/ws`
        );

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
