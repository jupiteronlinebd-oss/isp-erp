// Synthetic public CA fixtures only. Private keys were discarded; never enroll these on a host.
const certificates=[
  {
    "pem": "-----BEGIN CERTIFICATE-----\nMIIBfzCCASWgAwIBAgIUNbBoQA7wp2WUZSvcncAdazZgkIIwCgYIKoZIzj0EAwIw\nLTErMCkGA1UEAwwiU3ludGhldGljIEVSUCB0dW5uZWwgUUEgQ0EgaW5pdGlhbDAe\nFw0yMDAxMDEwMDAwMDBaFw00MDAxMDEwMDAwMDBaMC0xKzApBgNVBAMMIlN5bnRo\nZXRpYyBFUlAgdHVubmVsIFFBIENBIGluaXRpYWwwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAAQWEYld520xSSyVhkEw/bGpm+4eD9MDArYRGejuaJ3AuuzRDG9de7rp\n0gP1WsuTt2Ydre+bFGCaRZEQY9ZgYZwnoyMwITAPBgNVHRMBAf8EBTADAQH/MA4G\nA1UdDwEB/wQEAwIBBjAKBggqhkjOPQQDAgNIADBFAiEAwroGiflA/x7VKHhUCYUq\niguhYGipIUu2Zl9E5Bb3SkcCIGFVJzW9EsjRXyPhlN7O5PPJu6R53xuL/KkvODnA\n0cHY\n-----END CERTIFICATE-----\n",
    "sha256": "93014cfddbbf42e2150b5d21cfe8f9242be4b8b5057498feb5d12b857d3b44e7"
  },
  {
    "pem": "-----BEGIN CERTIFICATE-----\nMIIBgDCCASWgAwIBAgIUOlZmeOSB1979CAUTCS/utC8t8B4wCgYIKoZIzj0EAwIw\nLTErMCkGA1UEAwwiU3ludGhldGljIEVSUCB0dW5uZWwgUUEgQ0Egcm90YXRlZDAe\nFw0yMDAxMDEwMDAwMDBaFw00MDAxMDEwMDAwMDBaMC0xKzApBgNVBAMMIlN5bnRo\nZXRpYyBFUlAgdHVubmVsIFFBIENBIHJvdGF0ZWQwWTATBgcqhkjOPQIBBggqhkjO\nPQMBBwNCAARcMoJiDpgl9+M1zVd6EML/kvcxmz6BeFaJRTDP2dt1/2iLMUYK+DTV\nXa3paFBVQzqb8KdULxAV0aRu35qreKyFoyMwITAPBgNVHRMBAf8EBTADAQH/MA4G\nA1UdDwEB/wQEAwIBBjAKBggqhkjOPQQDAgNJADBGAiEA7fk1tV9+2djy7BkczwBk\nXkoxmFEL+7vjJf8WoatRgicCIQClSOh0HxeMab0tVrmFQ/jfR4aAUnei1nfQ/FS+\nNC4M6w==\n-----END CERTIFICATE-----\n",
    "sha256": "17331135b7d018705a1213b4a70afceb64a4d845ac73af1c3e4a35f4e9e94ad4"
  }
];
const trust={certificates:[certificates[0]]},rotatedTrust={certificates:[certificates[1]]};
function metadata(origin,config,overrides={}){return {installerTrust:{origin,...trust},listeners:["wireguard","l2tp","sstp","openvpn"].map(protocol=>{const c=config(protocol);return {protocol,endpoint:c.endpoint,port:c.port,...(protocol==="wireguard"?{serverPublicKey:c.serverPublicKey}:{}),...(["sstp","openvpn"].includes(protocol)?{serverTrust:trust}:{}),...(protocol==="openvpn"?{openvpnCompatibility:"routeros7",auth:"SHA256",allowPasswordTls:true}:{}),...(overrides[protocol]??{})};})};}
module.exports={trust,rotatedTrust,metadata};
