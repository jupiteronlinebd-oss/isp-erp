import type { LoaderFunctionArgs } from "react-router";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const url = new URL(request.url);
  const rawDeviceId = url.searchParams.get("device_id");
  let oltsQuery = "SELECT * FROM network_devices WHERE type = 'olt' ORDER BY name ASC";
  const bindings: number[] = [];

  if (rawDeviceId !== null) {
    const deviceId = Number(rawDeviceId);
    if (!/^\d+$/.test(rawDeviceId) || !Number.isSafeInteger(deviceId) || deviceId <= 0) {
      return Response.json({ success: false, message: "Invalid device_id" }, { status: 400 });
    }
    oltsQuery = "SELECT * FROM network_devices WHERE type = 'olt' AND id = ?";
    bindings.push(deviceId);
  }

  const { results: olts } = await env.DB.prepare(oltsQuery).bind(...bindings).all();
  const topology = await Promise.all(olts.map(async (olt: any) => {
    const { results: pons } = await env.DB.prepare(
      "SELECT * FROM olt_pon_ports WHERE device_id = ? ORDER BY pon_number ASC"
    ).bind(olt.id).all();

    const ponTree = await Promise.all(pons.map(async (pon: any) => {
      const [splitterRows, directRows] = await Promise.all([
        env.DB.prepare("SELECT * FROM splitters WHERE pon_port_id = ? ORDER BY id ASC")
          .bind(pon.id).all(),
        env.DB.prepare(
          "SELECT pc.*, c.name AS customer_name, c.phone AS customer_phone " +
          "FROM pon_port_customers pc LEFT JOIN customers c ON c.id = pc.customer_id " +
          "WHERE pc.pon_port_id = ? ORDER BY pc.ont_port_number ASC, pc.id ASC"
        ).bind(pon.id).all()
      ]);

      const splitters = await Promise.all(splitterRows.results.map(async (splitter: any) => {
        const { results: outputs } = await env.DB.prepare(
          "SELECT spc.*, c.name AS customer_name, c.phone AS customer_phone, " +
          "pc.ont_id, pc.ont_name, pc.ont_status, pc.ont_rx_power_dbm " +
          "FROM splitter_port_customers spc " +
          "LEFT JOIN customers c ON c.id = spc.customer_id " +
          "LEFT JOIN pon_port_customers pc ON pc.customer_id = spc.customer_id AND pc.pon_port_id = ? " +
          "WHERE spc.splitter_id = ? ORDER BY spc.output_port_number ASC"
        ).bind(pon.id, splitter.id).all();

        return {
          ...splitter,
          type: "splitter",
          outputs,
          total_outputs: outputs.length,
          connected_customers: outputs.filter((item: any) => item.customer_id != null).length
        };
      }));

      const splitterCustomerIds = new Set(
        splitters.flatMap((splitter: any) =>
          splitter.outputs.map((item: any) => Number(item.customer_id))
        )
      );
      const directCustomers = directRows.results.filter(
        (customer: any) => !splitterCustomerIds.has(Number(customer.customer_id))
      );

      return {
        ...pon,
        type: "pon",
        splitters,
        direct_customers: directCustomers,
        total_customers: splitterCustomerIds.size + directCustomers.length
      };
    }));

    return {
      ...olt,
      type: "olt",
      pons: ponTree,
      total_pon_ports: ponTree.length,
      total_splitters: ponTree.reduce((sum: number, pon: any) => sum + pon.splitters.length, 0),
      total_customers: ponTree.reduce((sum: number, pon: any) => sum + pon.total_customers, 0)
    };
  }));

  const stats = {
    total_olts: olts.length,
    total_pon_ports: topology.reduce((sum: number, olt: any) => sum + olt.total_pon_ports, 0),
    total_splitters: topology.reduce((sum: number, olt: any) => sum + olt.total_splitters, 0),
    total_customers: topology.reduce((sum: number, olt: any) => sum + olt.total_customers, 0)
  };

  return Response.json(
    { success: true, data: { topology, stats } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
