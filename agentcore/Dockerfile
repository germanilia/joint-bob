# The lean AgentCore Runtime image for Joint Bob automations. Build it with scripts/agentcore-deploy.mjs, which stages
# the executor's files into one build context. Joint Bob itself and the harness CLIs install at run start
# (executor/server.mjs, from the owner's exact release version), so a Joint Bob release or harness update never needs a
# rebuild: only agentcore/ changes do. AgentCore runs linux/arm64 containers by default.
FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates openssh-client procps bubblewrap \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/agentcore
COPY package.json ./
RUN npm install --omit=dev
COPY server.mjs ./executor.mjs
COPY idle.mjs install-harnesses.mjs ./

EXPOSE 8080
CMD ["node", "/opt/agentcore/executor.mjs"]
