import Redis from "ioredis";
import { Server } from "socket.io";

const channel = "truered:logs";
const origins = ["http://localhost:5173", "http://127.0.0.1:5173"];
const valid = id => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id);

export function createPublisher() {
  const redis = new Redis(process.env.REDIS_URL, {
    enableOfflineQueue: false, maxRetriesPerRequest: 0, commandTimeout: 1000,
  });
  redis.on("error", () => console.error("Log connection unavailable"));
  return {
    async publish(message) {
      try {
        await redis.publish(channel, JSON.stringify(message));
      } catch {
        console.error("Log update unavailable");
      }
    },
    close: () => redis.disconnect(),
  };
}

export async function attachLogs(server) {
  const io = new Server(server, {
    cors: { origin: origins },
    allowRequest: (req, done) => done(null, origins.includes(req.headers.origin)),
  });
  io.on("connection", socket => {
    let room;
    socket.on("subscribe", (id, ack) => {
      if (room) socket.leave(room);
      room = valid(id) ? "run:" + id.toLowerCase() : null;
      if (room) socket.join(room);
      if (typeof ack === "function") ack({ ok: Boolean(room) });
    });
  });

  const redis = new Redis(process.env.REDIS_URL);
  redis.on("error", () => console.error("Log subscription unavailable"));
  redis.on("message", (_, text) => {
    try {
      const update = JSON.parse(text);
      if (valid(update.runId)) io.to("run:" + update.runId.toLowerCase()).emit("update", update);
    } catch {
      console.error("Invalid log update");
    }
  });
  await redis.subscribe(channel);
  server.once("close", () => redis.disconnect());
}
