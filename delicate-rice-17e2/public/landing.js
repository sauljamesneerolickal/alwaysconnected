(() => {
    const STORAGE_KEY = "alwaysconnect-ai-demo-session-v1";
    const MAX_MESSAGES = 15;
    const MAX_LENGTH = 2000;

    const list = document.querySelector("[data-message-list]");
    const emptyState = document.querySelector("[data-empty-state]");
    const form = document.querySelector("[data-composer]");
    const input = document.querySelector("[data-input]");
    const sendButton = document.querySelector("[data-send-button]");
    const usage = document.querySelector("[data-usage]");
    const characterCount = document.querySelector("[data-character-count]");
    const limitNotice = document.querySelector("[data-limit-notice]");
    const newChatButtons = document.querySelectorAll("[data-new-chat]");

    let messages = loadSession();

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
        input.disabled = atLimit;
        sendButton.disabled = atLimit;
        input.placeholder = atLimit
            ? "Message limit reached — start a new chat"
            : "Message AlwaysConnect.ai";

        limitNotice.hidden = !atLimit;
        limitNotice.textContent = atLimit
            ? "This demonstration session has reached its 15-message limit. Select New chat to start again."
            : "";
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
            label.textContent = "AlwaysConnect.ai · simulated";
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

    function previousUserMessage() {
        return [...messages].reverse().find(message => message.role === "user")?.content || "";
    }

    function topicFrom(message) {
        const words = message
            .replace(/[^a-z0-9\s-]/gi, " ")
            .split(/\s+/)
            .filter(word => word.length > 3)
            .filter(word => !["this", "that", "with", "about", "would", "could", "should", "please", "there", "what", "when", "where", "which"].includes(word.toLowerCase()));

        return words.slice(0, 3).join(" ") || "that";
    }

    function choose(options, index) {
        return options[index % options.length];
    }

    function simulatedResponse(message, previousMessage) {
        const text = message.trim();
        const lower = text.toLowerCase();
        const prior = previousMessage;
        const count = userMessageCount();
        const topic = topicFrom(text);
        const isFollowUp = /\b(that|this|it|more|example|elaborate|why|how so|what about)\b/.test(lower) && prior;

        if (/^(hi|hello|hey|good morning|good afternoon|good evening)\b/.test(lower)) {
            return choose([
                "Hello! This is a simulated AlwaysConnect.ai reply. What would you like to explore?",
                "Hi there. I can help you think through a question, outline an idea, or suggest a next step — as a local demonstration.",
                "Welcome. Tell me what is on your mind, and I’ll provide a simulated conversational response."
            ], count);
        }

        if (/\b(thanks|thank you|thx)\b/.test(lower)) {
            return choose([
                "You’re welcome. Is there another part you’d like to think through?",
                "Glad that helped. You can continue with a follow-up or begin a new topic.",
                "Any time. What would be most useful to explore next?"
            ], count);
        }

        if (/\b(should i|recommend|suggestion|suggest|idea|advice|best way)\b/.test(lower)) {
            return `A practical way to approach ${topic} is to start with the smallest useful step, observe what changes, and then adjust. What outcome matters most to you?`;
        }

        if (isFollowUp) {
            return `Building on your earlier point about “${topicFrom(prior)},” a useful next detail would be the goal or constraint you want to optimize for. That would make the explanation more specific.`;
        }

        if (text.endsWith("?") || /\b(how|what|why|when|where|who|can you|could you|explain)\b/.test(lower)) {
            return `A concise way to think about ${topic} is to identify the goal, the available information, and the next decision. If you share the context you care about most, I can offer a more focused simulated answer.`;
        }

        return choose([
            `I understand. You mentioned ${topic}; one helpful next step is to clarify what you want to achieve before choosing an approach.`,
            `That makes sense. For ${topic}, it can help to separate the immediate action from the longer-term goal.`,
            `Thanks for sharing that. If you would like, we can turn your thought about ${topic} into a short plan or a clearer question.`
        ], count);
    }

    function submitMessage() {
        const content = input.value.trim();

        if (!content || remainingMessages() === 0) return;

        const priorMessage = previousUserMessage();
        const userMessage = { role: "user", content };
        messages.push(userMessage);
        messages.push({
            role: "assistant",
            content: simulatedResponse(content, priorMessage)
        });
        saveSession();

        input.value = "";
        resizeInput();
        renderConversation();
        input.focus();
    }

    function startNewChat() {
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
