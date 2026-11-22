import type { ActionFunctionArgs } from "react-router";
import { handleStaffLogin } from "../lib/staff-login.server";

export async function action(args: ActionFunctionArgs) {
  return handleStaffLogin(args);
}
