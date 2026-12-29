// Kettu Lite omits the Artifacts domain, so `ArtifactService` never instantiates `ArtifactTools`
// and the Office artifact importers/exporters (docx, mammoth, pptxgenjs, pptxtojson, exceljs) are
// unreachable at runtime. Stubbing them in the main/daemon bundles keeps unit tests intact while
// dropping several megabytes of unused Office converters from the packaged app.

import type { Plugin } from 'vite'

const STUBS: Readonly<Record<string, string>> = {
  'src/agent-host/artifacts/types/docx.ts':
    "export async function documentDocx() { throw new Error('Artifacts are omitted in Kettu Lite.') }\n",
  'src/agent-host/artifacts/types/docx-import.ts':
    "export class DocxMarkdown {}\nexport async function docxDocument() { throw new Error('Artifacts are omitted in Kettu Lite.') }\n",
  'src/agent-host/artifacts/types/pptx.ts':
    "export async function slidesPptx() { throw new Error('Artifacts are omitted in Kettu Lite.') }\n",
  'src/agent-host/artifacts/types/pptx-import.ts':
    "export async function pptxDeck() { throw new Error('Artifacts are omitted in Kettu Lite.') }\n",
  'src/agent-host/artifacts/types/xlsx.ts':
    "export async function xlsxWorkbook() { throw new Error('Artifacts are omitted in Kettu Lite.') }\nexport async function workbookXlsx() { throw new Error('Artifacts are omitted in Kettu Lite.') }\n",
}

export function omitArtifactOffice(): Plugin {
  return {
    name: 'kettu:omit-artifact-office',
    enforce: 'pre',
    load(id) {
      const normalized = id.split('?')[0]!.replaceAll('\\', '/')
      for (const [suffix, code] of Object.entries(STUBS)) {
        if (normalized.endsWith(`/${suffix}`)) return code
      }
      return null
    },
  }
}
