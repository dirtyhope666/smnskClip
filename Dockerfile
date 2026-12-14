FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates fonts-dejavu-core \
 && pip3 install --break-system-packages --no-cache-dir -U "yt-dlp[default]" faster-whisper \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN mkdir -p data && chown node data
USER node
CMD ["node", "server.js"]
