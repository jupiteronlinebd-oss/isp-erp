import { Link } from "react-router";

export function loader() {
  throw new Response("Not Found", { status: 404, statusText: "Not Found" });
}

export function ErrorBoundary() {
  return <main role="alert" style={{maxWidth:640,margin:"10vh auto",padding:24,fontFamily:"sans-serif"}}><h1>404 — Page not found</h1><p>The page you requested does not exist.</p><Link to="/">Return to Dashboard</Link></main>;
}

export default function NotFound() {
  return <main style={{maxWidth:640,margin:"10vh auto",padding:24,fontFamily:"sans-serif"}}><h1>404 — Page not found</h1><p>The page you requested does not exist.</p><Link to="/">Return to Dashboard</Link></main>;
}
