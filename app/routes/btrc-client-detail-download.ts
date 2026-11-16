import type { LoaderFunctionArgs } from "react-router";
import { downloadBtrcClientCsv } from "../lib/btrc-client-detail-csv.server";

// No default export: this is a resource route, not an HTML page.
export async function loader(args: LoaderFunctionArgs) {
 return downloadBtrcClientCsv(args);
}
