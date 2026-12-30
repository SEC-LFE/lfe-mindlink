FROM node:22-bookworm
WORKDIR /app
COPY . .
RUN npm ci --workspace=engine --omit=dev
ENV MINDLINK_PORT=7440
EXPOSE 7440
# The engine binds 127.0.0.1 by default; inside a container it must bind 0.0.0.0.
# Host-side exposure is restricted to localhost in docker-compose.yml.
CMD ["node", "--input-type=module", "-e", "import {startServer} from \"/app/engine/src/server.js\"; await startServer(\"/vault\",{port:7440,host:\"0.0.0.0\"});"]
