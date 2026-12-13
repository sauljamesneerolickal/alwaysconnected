
export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        // Identify the participant from the numeric URL.
        const match = url.pathname.match(
            /^\/(7560|8281)(\/.*)?$/
        );

        if (match) {
            const role = match[1] === "7560"
                ? "owner"
                : "recipient";

            const remainingPath = match[2] || "/";

            // Route this participant's API requests to the shared room.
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

            // Serve the same chat page to both participants.
            return env.ASSETS.fetch(
                new Request(new URL("/", url), request)
            );
        }

        // Root page can be used for initial local preview only.
        if (url.pathname === "/") {
            return env.ASSETS.fetch(request);
        }

        return new Response("Not Found", {
            status: 404
        });
    }
};
