// The 14 built-in segments and the 5 live Google Sheets they come from.
// sheetNames is an ordered list of accepted tab names: the first one found is used.
// When a tab is renamed in Google Sheets, add the new name at the front of the list.

const LIVE_SHEETS = [
  { id: "o1_to_o4", name: "CRM Audit Sheet (O1 to O4)", sheetId: "1SV_YMG6wYsp8IvZ66rTjJMtcsbjEYHg4r2L83LAq7aQ", fileName: "crm_audit_o1_to_o4.xlsx" },
  { id: "o5", name: "CRM Auto QA Audit - O5", sheetId: "17pUelHxCzOBArAhB9WcOkqJPLXy-Z8ouzHYdcDxMyp4", fileName: "O5.xlsx" },
  { id: "pc_male", name: "CRM Auto QA - PC Male", sheetId: "1tk_9ZS76bcVLxjEhOPbDxdP1pydDL-GhAYG2WG2Y9Ws", fileName: "PC_Male.xlsx" },
  { id: "pc_female", name: "CRM Auto QA - PC Female", sheetId: "13tlfM9yh4ICnHNEcz3ZBwsxU7rOrVloQdpsq_GlaFIU", fileName: "PC_Female.xlsx" },
  { id: "presales", name: "Auto QA - Presales", sheetId: "1Djk5-jEOI95zB6sZdgMZZB4-69YYEktcHqeRzWfuJ0A", fileName: "Presales.xlsx" }
];

const O1_O4 = "crm_audit_o1_to_o4.xlsx";

const SEGMENTS = [
  { id: "o1-male", name: "O1 Male", category: "Month 1", gender: "Male", fileName: O1_O4, sheetNames: ["Month 1 - Male"] },
  { id: "o1-female", name: "O1 Female", category: "Month 1", gender: "Female", fileName: O1_O4, sheetNames: ["Month 1 - Female Updated"] },
  { id: "o2-male", name: "O2 Male", category: "Month 2", gender: "Male", fileName: O1_O4, sheetNames: ["Month 2 - Male ", "Month 2 - Male"] },
  { id: "o2-female", name: "O2 Female", category: "Month 2", gender: "Female", fileName: O1_O4, sheetNames: ["Month 2 - Female updated", "Month 2 - Female Updated"] },
  { id: "o3-male", name: "O3 Male", category: "Month 3", gender: "Male", fileName: O1_O4, sheetNames: ["Month 3 - Male ", "Month 3 - Male"] },
  { id: "o3-female", name: "O3 Female", category: "Month 3", gender: "Female", fileName: O1_O4, sheetNames: ["Month 3 - Female Updated"] },
  { id: "o4-male", name: "O4 Male", category: "Month 4", gender: "Male", fileName: O1_O4, sheetNames: ["Month 4 - Male"] },
  { id: "o4-female", name: "O4 Female", category: "Month 4", gender: "Female", fileName: O1_O4, sheetNames: ["Month 4 - Female Updated"] },
  { id: "o5-male", name: "O5 Male", category: "Month 5", gender: "Male", fileName: "O5.xlsx", sheetNames: ["O5+ Male"] },
  { id: "o5-female", name: "O5 Female", category: "Month 5", gender: "Female", fileName: "O5.xlsx", sheetNames: ["O5+ Female"] },
  { id: "pc-male", name: "PC Male", category: "PC Segment", gender: "Male", fileName: "PC_Male.xlsx", sheetNames: ["PC Male - Entire Parameter wise - 2", "PC Male - Entire Parameter wise"] },
  { id: "pc-female", name: "PC Female", category: "PC Segment", gender: "Female", fileName: "PC_Female.xlsx", sheetNames: ["Pc Female Accuracy"] },
  { id: "presales-male", name: "Presales Male", category: "Presales", gender: "Male", fileName: "Presales.xlsx", sheetNames: ["Presales - Male (1)"] },
  { id: "presales-male-oct", name: "Presales Male (Oct)", category: "Presales", gender: "Male", fileName: "Presales.xlsx", sheetNames: ["Presales - Male"] }
];

function sheetUrlFor(fileName) {
  const s = LIVE_SHEETS.find(x => x.fileName === fileName);
  return s ? `https://docs.google.com/spreadsheets/d/${s.sheetId}/edit` : null;
}

module.exports = { LIVE_SHEETS, SEGMENTS, sheetUrlFor };
