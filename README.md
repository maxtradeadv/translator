# Translator

Cloudflare PWA for on-device PDF and XLSX translation. The browser downloads application dependencies and language models from external providers. Document contents and translated files stay on the device. Free results are temporary until downloaded. Closing or reloading the tab loses progress.

When checkout is enabled, the browser stores encrypted output locally in IndexedDB. The Worker receives order metadata and a decryption key, not the file. Configure GitHub deployment secrets CLOUDFLARE_API_TOKEN2 and CLOUDFLARE_ACCOUNT_ID and Worker payment secrets MIDTRANS_SERVER_KEY and MIDTRANS_SIGNATURE_SECRET_KEY.

Run the tests with `node --test` on Node 22.
