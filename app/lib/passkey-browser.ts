// Browser-only WebAuthn transport; security decisions are made on the Worker.
function encode(value:ArrayBuffer){return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function decode(value:string){if(!/^[A-Za-z0-9_-]+$/.test(value)||value.length>2048||value.length%4===1)throw Error("Invalid passkey options.");return Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));}
function supported(){if(!window.isSecureContext||!window.PublicKeyCredential||!navigator.credentials)throw Error("This browser does not support passkeys. Use an authorized recovery code or compatible device.");}
function origin(rpId:string){if(rpId!==window.location.hostname||window.location.protocol!=="https:")throw Error("Passkey origin mismatch.");}
export async function registerBrowserPasskey(options:{challenge:string;rpId:string;userHandle:string;userName:string}){
 supported();origin(options.rpId);
 const credential=await navigator.credentials.create({publicKey:{
  challenge:decode(options.challenge),rp:{id:options.rpId,name:options.rpId},user:{id:decode(options.userHandle),name:options.userName,displayName:options.userName},
  pubKeyCredParams:[{type:"public-key",alg:-7}],attestation:"none",authenticatorSelection:{residentKey:"preferred",userVerification:"required"},timeout:120000
 }});
 if(!(credential instanceof PublicKeyCredential)||!(credential.response instanceof AuthenticatorAttestationResponse))throw Error("Passkey setup cancelled.");
 return {id:credential.id,rawId:encode(credential.rawId),type:credential.type,response:{clientDataJSON:encode(credential.response.clientDataJSON),attestationObject:encode(credential.response.attestationObject)}};
}
export async function authenticateBrowserPasskey(options:{challenge:string;rpId:string;credentialId:string}){
 supported();origin(options.rpId);
 const credential=await navigator.credentials.get({publicKey:{challenge:decode(options.challenge),rpId:options.rpId,allowCredentials:[{type:"public-key",id:decode(options.credentialId)}],userVerification:"required",timeout:120000}});
 if(!(credential instanceof PublicKeyCredential)||!(credential.response instanceof AuthenticatorAssertionResponse))throw Error("Passkey verification cancelled.");
 const response=credential.response;
 return {id:credential.id,rawId:encode(credential.rawId),type:credential.type,response:{clientDataJSON:encode(response.clientDataJSON),authenticatorData:encode(response.authenticatorData),signature:encode(response.signature),userHandle:response.userHandle?encode(response.userHandle):null}};
}
