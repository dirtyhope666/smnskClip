FROM node:22-slim
ARG WHISPER_MODEL=base
ENV WHISPER_MODEL=$WHISPER_MODEL HF_HOME=/opt/hf
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates fonts-dejavu-core \
 && pip3 install --break-system-packages --no-cache-dir -U "yt-dlp[default,curl-cffi]" faster-whisper \
 && python3 -c "from faster_whisper import WhisperModel; WhisperModel('$WHISPER_MODEL', device='cpu', compute_type='int8')" \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN mkdir -p data && chown node data && chown -R node /opt/hf
USER node
CMD ["node", "server.js"]
