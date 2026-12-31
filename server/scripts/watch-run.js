import { io } from "socket.io-client";

const id = process.argv[2];
if (!/^[a-f0-9]{24}$/i.test(id)) throw new Error("Expected a Run ID");
const socket = io("http://127.0.0.1:4000", {
  transports: ["websocket"],
  extraHeaders: { Origin: "http://127.0.0.1:5173" },
});

socket.on("connect", () => socket.emit("subscribe", id, ({ ok }) => {
  if (!ok) throw new Error("Subscription rejected");
  console.log(new Date().toISOString(), "Subscribed", id);
}));
socket.on("update", update => {
  if (update.runId !== id.toLowerCase()) throw new Error("Unexpected Run ID");
  console.log(new Date().toISOString(), update.type, update.step ?? update.status,
    JSON.stringify(update.output?.slice(-120) ?? ""));
  if (update.type === "run") socket.close();
});
socket.on("connect_error", () => {
  console.error("Connection failed");
  socket.close();
  process.exitCode = 1;
});
