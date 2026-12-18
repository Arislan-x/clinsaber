# Third-party components

| Component | Use | Upstream |
|---|---|---|
| OpenCode 1.19.6 | Agent execution runtime and SDK; MIT | https://github.com/anomalyco/opencode |
| Baserow 2.4.3 | Persistent spreadsheet database; Open Source Edition MIT, paid components have separate terms | https://github.com/baserow/baserow |
| Tiptap | Rich-text editor; open-source core MIT | https://github.com/ueberdosis/tiptap |
| React | UI; MIT | https://github.com/facebook/react |
| MCP TypeScript SDK | Asset tool integration; MIT | https://github.com/modelcontextprotocol/typescript-sdk |
| R 4.6.2 | Statistical execution; GPL | https://www.r-project.org/ |
| docx | Word document generation; MIT | https://github.com/dolanmiu/docx |
| PptxGenJS | Dynamic OpenXML PowerPoint generation; MIT | https://github.com/gitbrent/PptxGenJS |
| pptx-preview | Client-side 1:1 OpenXML presentation rendering; ISC | https://github.com/501351981/pptx-preview |
| Papa Parse | CSV parsing; MIT | https://github.com/mholt/PapaParse |
| Lucide | UI icons; ISC | https://github.com/lucide-icons/lucide |

OpenWork v0.18.71 was inspected as a potential desktop foundation (tag commit `5d25d77428578d2085c942f259156c6cf4d94764`). This first demo uses the shared OpenCode runtime and an independent ClinSaber asset UI, with MCP configuration for integration; it does not claim to be a completed OpenWork fork.

R was downloaded from the Tsinghua CRAN mirror and its Windows Authenticode signature was validated before installation. Baserow was retrieved via `docker.1ms.run` because Docker Hub was unreachable; image digest: `sha256:304bebe22bf4c66d96d11bb746727492fa91637bd6deb807b2ef464f071c215c`.

Full dependency licenses are distributed with their packages in node_modules or the installed runtimes. Public sample reference metadata identifies its DOI source. All patient records supplied with this demo are synthetic.
