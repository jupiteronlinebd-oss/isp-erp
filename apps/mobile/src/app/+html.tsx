import { ScrollViewStyleReset, useServerDocumentContext } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

const serviceWorker = `if ('serviceWorker' in navigator && location.protocol === 'https:') { window.addEventListener('load', () => { navigator.serviceWorker.register('/mobile-app/sw.js', { scope: '/mobile-app/' }).catch(() => undefined); }); }`;
export default function Root({ children }: PropsWithChildren) {
  const { headNodes, bodyNodes, htmlAttributes, bodyAttributes } = useServerDocumentContext();
  return <html lang="en" {...htmlAttributes}><head><meta charSet="utf-8"/><meta httpEquiv="X-UA-Compatible" content="IE=edge"/><meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no"/><meta name="theme-color" content="#123b54"/><meta name="mobile-web-app-capable" content="yes"/><meta name="apple-mobile-web-app-capable" content="yes"/><meta name="apple-mobile-web-app-status-bar-style" content="default"/><link rel="manifest" href="/mobile-app/manifest.json"/><link rel="apple-touch-icon" href="/mobile-app/icon-192.png"/><script dangerouslySetInnerHTML={{__html:serviceWorker}}/><ScrollViewStyleReset/>{headNodes}</head><body {...bodyAttributes}>{children}{bodyNodes}</body></html>;
}
