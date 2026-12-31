import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { parseWorkbook, resolveCells, workbookText, type Workbook } from '@shared/artifact-sheet'
import { sheetCsv } from '@shared/sheet-csv'
import { workbookXlsx, xlsxWorkbook } from './xlsx'

type Change = (xml: string) => string

/** A file ExcelJS writes, with its parts changed to hold what ExcelJS does not write. */
async function made(
  fill: (sheet: ExcelJS.Worksheet, file: ExcelJS.Workbook) => void,
  parts: Record<string, Change> = {},
): Promise<Uint8Array> {
  const file = new ExcelJS.Workbook()
  fill(file.addWorksheet('Data'), file)
  const zip = await JSZip.loadAsync(await file.xlsx.writeBuffer())
  for (const [name, change] of Object.entries(parts)) {
    const before = await zip.file(name)!.async('string')
    const after = change(before)
    expect(after).not.toBe(before)
    zip.file(name, after)
  }
  return zip.generateAsync({ type: 'uint8array' })
}

const SHEET = 'xl/worksheets/sheet1.xml'
/** The file opened, one cell changed as an edit does, saved back and opened again. */
async function savedBack(bytes: Uint8Array) {
  const { book, lost } = await xlsxWorkbook(bytes)
  const edited: Workbook = structuredClone(book)
  edited.sheets[0]!.cells.Z1 = 'edited'
  const checked = parseWorkbook(workbookText(edited))
  if ('problems' in checked) throw new Error(checked.problems.join(' '))
  const written = await workbookXlsx('Test', checked.book)
  const again = await xlsxWorkbook(written)
  // Nothing but the edited cell differs.
  for (const [i, sheet] of edited.sheets.entries()) {
    expect(resolveCells(again.book, again.book.sheets[i]!)).toEqual(resolveCells(edited, sheet))
  }
  return { book, lost, written, again: again.book }
}

describe('XLSX custom filters', () => {
  it.each([
    ['<customFilter val="*foo*"/>', 'seafood'],
    ['<customFilter val="a?b"/>', 'axb'],
    ['<customFilter operator="notEqual" val="a?b"/>', 'foo'],
  ])('drops only the column containing %s', async (rule, text) => {
    const fill = (sheet: ExcelJS.Worksheet) => {
      sheet.getColumn(1).values = ['ID', 'a~~b', '~*?', '~*x']
      sheet.getColumn(2).values = ['Text', text, 'axb', 'afoo']
      sheet.getColumn(3).values = ['Key', 'a', 'a*', 'a']
      for (const row of [3, 4]) sheet.getRow(row).hidden = true
    }
    const column = (id: number, rules: string) =>
      `<filterColumn colId="${id}"><customFilters>${rules}</customFilters></filterColumn>`
    const filter =
      '<autoFilter ref="A1:C4">' +
      column(0, '<customFilter val="a~~~~b"/><customFilter val="~~~*~?"/>') +
      column(1, `<customFilter val="other"/>${rule}`) +
      column(2, '<customFilter operator="lessThanOrEqual" val="a*"/>') +
      '</autoFilter>'
    const insert = (xml: string) => xml.replace('</sheetData>', `$&${filter}`)
    const { book, lost, again } = await savedBack(await made(fill, { [SHEET]: insert }))
    const sheet = book.sheets[0]!
    expect(lost).toEqual([{ kind: 'filters', count: 1 }])
    expect(Object.keys(sheet.filter?.columns ?? {})).toEqual(['A', 'C'])
    expect(sheet.hiddenRows).toEqual(['3'])
    expect(sheetCsv(book, sheet)).toBe(`ID,Text,Key\r\na~~b,${text},a\r\n`)
    expect(again.sheets[0]!.filter).toEqual(sheet.filter)
  })
})
