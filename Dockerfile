FROM node:22-alpine

WORKDIR /app
COPY package.json README.md ./
COPY bin ./bin
COPY engine ./engine
COPY editor ./editor
COPY server ./server
COPY lib ./lib
COPY scripts ./scripts
COPY prompts ./prompts
COPY examples ./examples
COPY demo ./demo
COPY dist/dock-anything.embed.js ./dist/dock-anything.embed.js

ENV PORT=8000
ENV HOST=0.0.0.0
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/http.js", "8000"]
