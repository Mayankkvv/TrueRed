import "dotenv/config";
import SmeeClient from "smee-client";

const { SMEE_URL, PORT = "4000" } = process.env;
if (!SMEE_URL) {
  console.error("SMEE_URL is required");
  process.exit(1);
}

const target = `http://127.0.0.1:${PORT}/webhooks/github`;
const smee = new SmeeClient({
  source: SMEE_URL,
  target,
  queryForwarding: false,
  logger: {
    info(message) {
      // Keep the channel URL out of the console.
      if (message.startsWith("Connected to ")) console.log("Smee connected");
      if (message.startsWith("POST ")) console.log(message);
    },
    error() {
      console.error("Smee connection or forwarding error");
    },
  },
});

try {
  await smee.start();
} catch {
  console.error("Could not start Smee");
  process.exit(1);
}
