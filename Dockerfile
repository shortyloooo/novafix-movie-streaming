FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node package.json *.mjs ./
COPY --chown=node:node public ./public
RUN mkdir -p /var/lib/novafix/data /var/lib/novafix/media /var/lib/novafix/downloads && chown -R node:node /var/lib/novafix
ENV NODE_ENV=production PORT=4188 NOVAFIX_DATA_DIR=/var/lib/novafix/data NOVAFIX_MEDIA_DIR=/var/lib/novafix/media NOVAFIX_DOWNLOAD_DIR=/var/lib/novafix/downloads
USER node
EXPOSE 4188
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs", "--lan"]
