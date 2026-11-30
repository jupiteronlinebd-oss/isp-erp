# Collector profiles

Open **Collector** in the ERP sidebar as the platform Super Admin. Use **Ubuntu Collector** for the existing host connection status and installer. Under **Vendor MIB & device profiles**, select **Add profile**, enter the device type, vendor and model, and choose a collection driver. For SNMP devices, load a vendor MIB template or fill in the OID, scale and value mappings. Use an enabled attendance adapter for terminals. Save a draft or publish the profile. Updating a draft keeps the previous published revision available.

An ISP operator selects a published profile in the existing MikroTik, OLT/Switch or Attendance add-device form. The device's address, credentials, identifiers and Branch/POP are entered on that installation. Profile revisions contain configuration defaults only. Updating a profile affects future selections. A new type or model can use an installed driver. A device that introduces a new wire protocol needs a compatible driver.

## Installation

Apply `migrations/2026-12-08-collector-profile-catalog.sql` to the local standalone database or to the dedicated shared catalog database using the project's normal recovery procedure. For a shared catalog, provision the same `COLLECTOR_CATALOG_DB` D1 binding and `COLLECTOR_CATALOG_ISSUER` on participating ERP installations. Set `COLLECTOR_CATALOG_PUBLISHER=1` only on the platform owner's installation. The issuer must equal that installation's server-verified tenant identity. A standalone deployment without the shared binding publishes locally. Data-plane and control-plane payment databases cannot serve as the shared binding.

After enrollment the existing Ubuntu Collector uses its outbound ERP connection. The initial installation on a new Ubuntu host still requires the existing one-time installer.
