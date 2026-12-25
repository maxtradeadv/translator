# Translator

Cloudflare PWA for on-device PDF and spreadsheet translation. The language menu supports Indonesian, English, Japanese, Simplified and Traditional Chinese, Korean, German, Arabic, Russian, Thai, Vietnamese, French, and Spanish. The browser Translator API is used when available; otherwise local OPUS models are downloaded. Language pairs without a direct model are translated through English. Traditional Chinese uses local character conversion around the Chinese model. First use of each model can require a large download.

Spreadsheet inputs: XLSX, XLSM, XLSB, XLS, XLTX, XLTM, XLT, and CSV. Modern OOXML formats (XLSX, XLSM, XLTX, XLTM) are edited in place so formulas and package features remain in the original file. XLS, XLSB, and XLT are translated with SheetJS and exported as XLSX (or XLSM when macros are detected); CSV remains CSV. Conversion of legacy formats may not preserve every chart, external connection, macro, or specialized Excel feature, so review converted workbooks. Formula cells are left unchanged. PDF and spreadsheet files are processed in the browser; document contents and translated files stay on the device. Free results are temporary until downloaded. Closing or reloading the tab loses progress.

The browser downloads application dependencies and language models from external providers. When checkout is enabled, the browser stores encrypted output locally in IndexedDB. The Worker receives order metadata and a decryption key, not the file. Configure GitHub deployment secrets `CLOUDFLARE_API_TOKEN2` and `CLOUDFLARE_ACCOUNT_ID`, and Worker payment secrets `MIDTRANS_SERVER_KEY` and `MIDTRANS_SIGNATURE_SECRET_KEY`.

Run the tests with `node --test` on Node 22.
