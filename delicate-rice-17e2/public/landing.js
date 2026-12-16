(() => {
    const STORAGE_KEY = "alwaysconnect-ai-session-v1";
    const MAX_MESSAGES = 15;
    const MAX_LENGTH = 2000;

    const workerBase =
        window.location.hostname === "localhost" ||
            window.location.hostname === "127.0.0.1"
            ? window.location.origin
            : "https://alwaysconnected.alwaysconnected.workers.dev";

    const list = document.querySelector("[data-message-list]");
    const emptyState = document.querySelector("[data-empty-state]");
    const form = document.querySelector("[data-composer]");
    const input = document.querySelector("[data-input]");
    const sendButton = document.querySelector("[data-send-button]");
    const usage = document.querySelector("[data-usage]");
    const characterCount = document.querySelector("[data-character-count]");
    const limitNotice = document.querySelector("[data-limit-notice]");
    const statusText = document.querySelector("[data-status-text]");
    const newChatButtons = document.querySelectorAll("[data-new-chat]");

    let messages = loadSession();
    let isLoading = false;
    let errorMessage = "";
    let sessionEpoch = 0;

    function loadSession() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));

            if (!Array.isArray(saved)) return [];

            return saved.filter(message =>
                message &&
                (message.role === "user" || message.role === "assistant") &&
                typeof message.content === "string" &&
                message.content.length <= MAX_LENGTH
            );
        } catch {
            return [];
        }
    }

    function saveSession() {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    }

    function userMessageCount() {
        return messages.filter(message => message.role === "user").length;
    }

    function remainingMessages() {
        return Math.max(0, MAX_MESSAGES - userMessageCount());
    }

    function updateComposer() {
        const remaining = remainingMessages();
        const atLimit = remaining === 0;

        usage.textContent = `Messages remaining: ${remaining} / ${MAX_MESSAGES}`;
        characterCount.textContent = `${input.value.length.toLocaleString()} / ${MAX_LENGTH.toLocaleString()}`;
        input.disabled = atLimit || isLoading;
        sendButton.disabled = atLimit || isLoading;
        sendButton.textContent = isLoading ? "..." : "Send";

        if (statusText) {
            statusText.textContent = isLoading ? "Thinking..." : "AI assistant";
        }

        input.placeholder = atLimit
            ? "Message limit reached — start a new chat"
            : isLoading
                ? "Waiting for response..."
                : "Message AlwaysConnect.ai";

        if (errorMessage) {
            limitNotice.hidden = false;
            limitNotice.classList.add("is-error");
            limitNotice.textContent = errorMessage;
        } else if (atLimit) {
            limitNotice.hidden = false;
            limitNotice.classList.remove("is-error");
            limitNotice.textContent =
                "This session has reached its 15-message limit. Select New chat to start again.";
        } else {
            limitNotice.hidden = true;
            limitNotice.classList.remove("is-error");
            limitNotice.textContent = "";
        }
    }

    function resizeInput() {
        input.style.height = "auto";
        input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
    }

    function renderMessage(message) {
        const article = document.createElement("article");
        article.className = `message ${message.role}`;

        const bubble = document.createElement("div");
        bubble.className = "message-bubble";

        if (message.role === "assistant") {
            const label = document.createElement("span");
            label.className = "message-label";
            label.textContent = "AlwaysConnect.ai";
            bubble.appendChild(label);
        }

        const text = document.createElement("div");
        text.textContent = message.content;
        bubble.appendChild(text);
        article.appendChild(bubble);
        list.appendChild(article);
    }

    function renderConversation() {
        list.innerHTML = "";
        emptyState.hidden = messages.length > 0;

        messages.forEach(renderMessage);
        updateComposer();
        requestAnimationFrame(() => {
            list.parentElement.scrollTop = list.parentElement.scrollHeight;
        });
    }

    async function submitMessage() {
        const content = input.value.trim();

        if (!content || isLoading || remainingMessages() === 0) return;

        const currentEpoch = sessionEpoch;
        const userMessage = { role: "user", content };

        errorMessage = "";
        messages.push(userMessage);
        saveSession();

        input.value = "";
        resizeInput();
        isLoading = true;
        renderConversation();

        try {
            const response = await fetch(`${workerBase}/api/ai/chat`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ messages })
            });

            const data = await response.json().catch(() => null);

            if (currentEpoch !== sessionEpoch) return;

            if (!response.ok || !data?.success || typeof data.reply !== "string") {
                throw new Error(data?.error || "Unable to get a response right now.");
            }

            messages.push({
                role: "assistant",
                content: data.reply
            });
            saveSession();
        } catch (error) {
            if (currentEpoch !== sessionEpoch) return;

            console.error("AI chat request failed:", error);
            if (messages[messages.length - 1] === userMessage) {
                messages.pop();
                saveSession();
                input.value = content;
                resizeInput();
            }
            errorMessage = error?.message || "Unable to reach AlwaysConnect.ai right now.";
        } finally {
            if (currentEpoch === sessionEpoch) {
                isLoading = false;
                renderConversation();
                input.focus();
            }
        }
    }

    function startNewChat() {
        sessionEpoch += 1;
        isLoading = false;
        errorMessage = "";
        messages = [];
        sessionStorage.removeItem(STORAGE_KEY);
        input.value = "";
        resizeInput();
        renderConversation();
        input.focus();
    }

    form.addEventListener("submit", event => {
        event.preventDefault();
        submitMessage();
    });

    input.addEventListener("input", () => {
        if (errorMessage) errorMessage = "";
        resizeInput();
        updateComposer();
    });

    input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submitMessage();
        }
    });

    newChatButtons.forEach(button => {
        button.addEventListener("click", startNewChat);
    });

    resizeInput();
    renderConversation();
})();
