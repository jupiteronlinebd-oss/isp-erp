import { Link, isRouteErrorResponse, useRouteError } from "react-router";
import { useEffect } from "react";

export function loader() {
  throw new Response("Not Found", { status: 404, statusText: "Not Found" });
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const message = isRouteErrorResponse(error)
    ? (typeof error.data === "string" ? error.data : error.statusText)
    : error instanceof Error ? error.message : String(error ?? "Unknown route error");

  useEffect(() => {
    console.error("Route Error:", {
      message,
      status,
      stack: error instanceof Error ? error.stack : undefined,
      data: isRouteErrorResponse(error) ? error.data : undefined,
    });
  }, [error, message, status]);

  return (
    <main role="alert" style={{ maxWidth: 640, margin: "10vh auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>{status === 404 ? "404 — Page not found" : "Unexpected Server Error"}</h1>
      <p>{status === 404 ? "The page you requested does not exist." : message}</p>
      <Link to="/">Return to Dashboard</Link>
    </main>
  );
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
