import { Form, Link, useLoaderData } from "react-router";
import { loader as searchLoader, type SearchGroup } from "./api.global-search";
import type { LoaderFunctionArgs } from "react-router";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useUiLanguage } from "../lib/use-ui-language";

export const headers = () => ({"Cache-Control":"private, no-store"});
export async function loader(args:LoaderFunctionArgs) {
  const response = await searchLoader(args);
  if (!response.ok) throw response;
  const {groups} = await response.json() as {groups:SearchGroup[]};
  return {groups, q:new URL(args.request.url).searchParams.get("q") ?? ""};
}
export default function SearchResults() {
  const {groups,q} = useLoaderData<typeof loader>();
  const {t} = useUiLanguage();
  return <main><h1>{t("Search results")}</h1>
    <Form method="get" role="search"><UnifiedSearchBar key={q} name="q" minLength={2} maxLength={80}
      required defaultValue={q} placeholder={t("Search ERP")}/></Form>
    {groups.map(group=><section key={group.category}><h2>{t(group.category)}</h2>
      <ul>{group.matches.map(match=><li key={match.href}><Link to={match.href}>{match.label}</Link></li>)}</ul>
    </section>)}
    {!groups.length && <p role="status">{t("No matches")}</p>}
  </main>;
}
