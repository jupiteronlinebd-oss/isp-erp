import type {LoaderFunctionArgs} from "react-router";
import {serveVpnNodeSource} from "../lib/vpn-node-source.server";
export function loader({request}:LoaderFunctionArgs){return serveVpnNodeSource(request,"bootstrap");}
