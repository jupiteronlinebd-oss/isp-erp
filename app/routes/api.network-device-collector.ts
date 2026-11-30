import type {ActionFunctionArgs} from "react-router";
import {collectorTasks} from "../lib/device-collector.server";
import type {AuthEnv} from "../lib/auth.server";
export function action({request,context}:ActionFunctionArgs){return collectorTasks(request,context.cloudflare.env as AuthEnv)}
