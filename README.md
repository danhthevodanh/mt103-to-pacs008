# MT103 → pacs.008

Convert a SWIFT MT103 payment to ISO 20022 `pacs.008.001.08` in the browser, and see what happened to **every** source field.

**[Open the live demo](https://danhthevodanh.github.io/mt103-to-pacs008/)** · [![CI](https://github.com/danhthevodanh/mt103-to-pacs008/actions/workflows/ci.yml/badge.svg)](https://github.com/danhthevodanh/mt103-to-pacs008/actions/workflows/ci.yml)

![The tool shows two blocked addresses and a proposed repair](docs/screenshot.png)

## The problem

For decades, banks sent cross-border payments as MT103 messages. An address in an MT103 is often three lines of free text:

```
:59:/DE89370400440532013000
NORDLICHT ROESTEREI GMBH
SPEICHERSTRASSE 12
20457 HAMBURG, GERMANY
```

Since 14 November 2026, cross-border (CBPR+) messages must carry the town and the country in their own elements. A simple converter can put this text in `<AdrLine>`. The XML is valid against the schema, but the payment network does not accept the address.

This tool finds that problem, and proposes a structured version for a person to confirm.

## What it does

- Reads sent and received MT103 messages, and writes `pacs.008.001.08` XML.
- Gives each source field one or more rows: **Mapped**, **Check**, **Not carried** or **Blocked**.
- Proposes a `50F`/`59F` repair when the free text ends with a clear country name.
- Checks IBAN digits, currency decimals, dates, the SWIFT character set, and charge and currency rules (C02, D51, D75, E13, E15).
- Runs fully in the page. A Content Security Policy blocks network connections from scripts.

## Run it

There is no build step and no runtime dependency.

```bash
python -m http.server 8000     # then open http://localhost:8000
npm test                       # unit tests, Node 20 or later
pip install xmlschema && python test/xsd_check.py   # check the output against the ISO schema
```

## Design decisions

| Decision | Reason |
|---|---|
| The tool never applies an address repair by itself. | `GEORGIA` is a country and a US state. `WILMINGTON DE` is not in Germany. A wrong country affects sanctions screening. |
| It does not create a missing UETR. | The UETR tracks one payment from end to end. A new one would hide the original problem. |
| Amounts stay strings. | Floating-point numbers cannot hold all decimal amounts exactly. |
| Schema-valid is not the same as acceptable. | The schema permits free-text addresses. The usage rule does not. The tests check both separately. |
| The schema check has a control case that must fail. | A check that cannot fail proves nothing. |

## Assumptions and limits

- The full CBPR+ usage guidelines are on SWIFT MyStandards and were **not** used. The mapping follows the public ISO schema and published bank guides. Do not use this tool to release payments.
- MT103 does not state the settlement method directly. The tool uses `COVE` if a reimbursement bank is present, and assumes `INDA` if not. It marks this for a check.
- MT103 does not state which bank took a `71F` charge. The tool uses the sender, and marks this for a check.
- Fields `13C`, `26T`, `51A` and `77T`, and some `23E` codes, are reported but not converted.
- The output is the `Document` only, without the business application header (`head.001`).

## Sources

- ISO 20022 schema `pacs.008.001.08`, in `schema/`
- [J.P. Morgan: ISO 20022 mapping guide](https://jpmorgan.com/content/dam/jpmorgan/documents/payments/iso20022-mapping-guide.pdf) (field mapping)
- [Standard Chartered: CBPR+ address guidelines](https://www.sc.com/en/uploads/sites/66/content/docs/sc-cib-tb-ISO-20022%E2%80%93CBPR-Address-guidelines-H2H-and-API-sept-2025.pdf) (hybrid address rules, and conversion from `50F`/`59F`)
- [Swift: address structuring FAQ](https://www.swift.com/standards/iso-20022/iso-20022-faqs/swift-ai-address-structuring-model) (end of unstructured addresses)

All banks, people and accounts in the examples are fictional. MIT licence for the code; the ISO schema has its own terms.
