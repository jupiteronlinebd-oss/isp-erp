import { Link } from "react-router";

export function loader() {
  return new Response(null, { status: 404 });
}

export default function NotFound() {
  return (
    <main style={{ maxWidth: 640, margin: "10vh auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>404 — Page not found</h1>
      <p>The page you requested does not exist.</p>
      <Link to="/">Return to Dashboard</Link>
    </main>
  );
}
