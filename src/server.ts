import { createServer } from "node:http";

const PORT = 3000;

const server = createServer((_req, res) => {
  res.writeHead(200, {
    "Content-Type": "application/json",
  });

  res.end(
    JSON.stringify({
      message: "Tomato Backend is running!",
    }),
  );
});

server.listen(PORT, () => {
  console.log(`Tomato backend running on http://localhost:${PORT}`);
});