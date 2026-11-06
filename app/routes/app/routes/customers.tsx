
import { useEffect, useState } from "react";

type Customer = {
  id: number | string;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  package_name?: string;
  speed_mbps?: number;
  status?: string;
  monthly_bill?: number;
  balance?: number;
};

type Pagination = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
};

export default function Customers() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadCustomers() {
      setLoading(true);
      setError("");

      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: "20"
        });

        if (query.trim()) params.set("q", query.trim());

        const response = await fetch(
          `/api/customers?${params.toString()}`
        );

        const result = await response.json();

        if (!response.ok || !result.success) {
          throw new Error(result.message || "Customer load failed");
        }

        if (active) {
          setCustomers(result.data || []);
          setPagination(result.pagination || null);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "কাস্টমার লোড করা যায়নি"
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    loadCustomers();

    return () => {
      active = false;
    };
  }, [page, query]);

  function handleSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(search);
  }

  return (
    <div style={{ maxWidth: 1200, margin: "0 auto" }}>
      <div style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 12,
        marginBottom: 24
      }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700 }}>Customers</h1>
          <p style={{ color: "#64748b", marginTop: 5 }}>
            Customer Management
          </p>
        </div>

        <form onSubmit={handleSearch} style={{
          display: "flex",
          gap: 8,
          flexWrap: "wrap"
        }}>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="নাম, ফোন বা ইমেইল দিয়ে খুঁজুন"
            style={{
              padding: "11px 12px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              minWidth: 230
            }}
          />
          <button type="submit" style={{
            padding: "11px 18px",
            background: "#2563eb",
            color: "white",
            border: 0,
            borderRadius: 8,
            cursor: "pointer"
          }}>
            Search
          </button>
        </form>
      </div>

      <div style={{
        background: "white",
        borderRadius: 12,
        padding: 18,
        boxShadow: "0 1px 4px #00000012"
      }}>
        {pagination && (
          <p style={{ color: "#64748b", marginBottom: 14 }}>
            মোট Customer: {pagination.total} | প্রতি পেজে: 20 জন
          </p>
        )}

        {loading ? (
          <p>Customer লোড হচ্ছে...</p>
        ) : error ? (
          <p style={{ color: "#dc2626" }}>{error}</p>
        ) : customers.length === 0 ? (
          <p>কোনো Customer পাওয়া যায়নি।</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{
              width: "100%",
              borderCollapse: "collapse",
              minWidth: 700
            }}>
              <thead>
                <tr style={{ background: "#f1f5f9", textAlign: "left" }}>
                  {["Name", "Phone", "Package", "Monthly Bill", "Balance", "Status"].map((heading) => (
                    <th key={heading} style={{
                      padding: 12,
                      borderBottom: "1px solid #e2e8f0"
                    }}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {customers.map((customer) => (
                  <tr key={customer.id}>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      {customer.name}
                    </td>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      {customer.phone}
                    </td>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      {customer.package_name || "—"}
                    </td>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      ৳{customer.monthly_bill ?? 0}
                    </td>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      ৳{customer.balance ?? 0}
                    </td>
                    <td style={{ padding: 12, borderBottom: "1px solid #e2e8f0" }}>
                      {customer.status || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          marginTop: 20
        }}>
          <button
            disabled={!pagination?.hasPrevious || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            style={{
              padding: "9px 16px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              background: "white",
              cursor: "pointer"
            }}
          >
            ← Previous
          </button>

          <span>
            Page {pagination?.page ?? page} / {pagination?.totalPages ?? 0}
          </span>

          <button
            disabled={!pagination?.hasNext || loading}
            onClick={() => setPage((p) => p + 1)}
            style={{
              padding: "9px 16px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              background: "white",
              cursor: "pointer"
            }}
          >
            Next →
          </button>
        </div>
      </div>
    </div>
  );
}
