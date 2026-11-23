import NetworkWorkspace from "../components/NetworkWorkspace";

export async function loader() { return null; }

export default function NetworkPage(){
  return <NetworkWorkspace view="diagram"/>;
}
