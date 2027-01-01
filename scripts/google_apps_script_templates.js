/**
 * photo-gc — Google Apps Script Template Pool Generator (Option B)
 *
 * Creates 100 ready-to-use event folder slots inside `library/_template/`
 * (reusing `library/_templates/` if it already exists), each containing a
 * user-owned `README.md` with placeholder YAML frontmatter.
 *
 * Why this works with Service Account Edit Mode:
 * - Service accounts have 0 GB personal "My Drive" storage quota, so they
 *   cannot create new content files (`README.md`).
 * - Once YOU run this script as the Drive owner, every `README.md` is owned
 *   by you. The `photo-gc` Cloud Function (`consumeTemplateAndImport`) can
 *   then move `event-NNN` into `library/YYYY/`, rename it to
 *   `YYYY-MM-DD_event-slug`, overwrite `README.md`, and move the day's images
 *   into it (0 extra quota, preserves `driveFileId`).
 *
 * How to run:
 * 1. Go to https://script.google.com and click "New project".
 * 2. Paste this entire file into `Code.gs` and save.
 * 3. Adjust `LIBRARY_FOLDER_ID` if you have a specific `library` folder ID
 *    (leave empty to auto-find the folder named `library` inside `photo-gc`).
 * 4. Select `createTemplateBatch` and click Run (grant Drive access once).
 * 5. Whenever the pool runs low, run `createTemplateBatch` again — it
 *    automatically continues numbering (`event-101` .. `event-200`, etc.)!
 */

const LIBRARY_FOLDER_ID = ""; // Optional: paste Drive folder ID of `library/`
const TEMPLATE_DIR_NAME = "_template"; // Reuses `_templates` if it already exists
const BATCH_SIZE = 100; // Number of new template folders to create per run
const SLOT_PREFIX = "event-";

const TEMPLATE_README = [
  "---",
  'id: ""',
  'title: ""',
  "date_start: ",
  "date_end: ",
  'location: ""',
  'geo: ""',
  "people: []",
  "tags: []",
  'cover: ""',
  "visibility: private",
  "---",
  "",
  "# Event",
  "",
].join("\n");

function getOrCreateTemplateRoot_() {
  let libraryFolder = null;

  if (LIBRARY_FOLDER_ID) {
    libraryFolder = DriveApp.getFolderById(LIBRARY_FOLDER_ID);
  } else {
    const pgcIt = DriveApp.getFoldersByName("photo-gc");
    while (pgcIt.hasNext() && !libraryFolder) {
      const pgc = pgcIt.next();
      const libIt = pgc.getFoldersByName("library");
      if (libIt.hasNext()) {
        libraryFolder = libIt.next();
      }
    }
    if (!libraryFolder) {
      const libIt = DriveApp.getFoldersByName("library");
      if (libIt.hasNext()) {
        libraryFolder = libIt.next();
      }
    }
  }

  if (!libraryFolder) {
    throw new Error(
      "Could not find `library/` folder. Paste its Drive folder ID into LIBRARY_FOLDER_ID."
    );
  }

  // Reuse existing `_template` or `_templates` folder inside `library/`
  const existing = libraryFolder.getFoldersByName("_template");
  if (existing.hasNext()) return existing.next();

  const existingPlural = libraryFolder.getFoldersByName("_templates");
  if (existingPlural.hasNext()) return existingPlural.next();

  return libraryFolder.createFolder(TEMPLATE_DIR_NAME);
}

function listExistingSlotNumbers_(templateRoot) {
  const nums = new Set();
  let maxNum = 0;
  const it = templateRoot.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    const m = f.getName().match(/^event-(\d+)$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      nums.add(n);
      if (n > maxNum) maxNum = n;
    }
  }
  return { nums, maxNum };
}

function formatSlotName_(num) {
  return SLOT_PREFIX + String(num).padStart(3, "0");
}

/**
 * Main entrypoint: creates `BATCH_SIZE` new `event-NNN` folders with `README.md`.
 * Safe to re-run anytime — skips existing slots and continues from max + 1.
 */
function createTemplateBatch() {
  const templateRoot = getOrCreateTemplateRoot_();
  const { maxNum } = listExistingSlotNumbers_(templateRoot);
  const start = maxNum + 1;
  const end = start + BATCH_SIZE - 1;
  let created = 0;

  Logger.log(
    `Creating template slots ${formatSlotName_(start)} .. ${formatSlotName_(end)} in ${templateRoot.getName()} (${templateRoot.getId()})`
  );

  for (let n = start; n <= end; n++) {
    const slotName = formatSlotName_(n);
    const existing = templateRoot.getFoldersByName(slotName);
    const folder = existing.hasNext()
      ? existing.next()
      : templateRoot.createFolder(slotName);

    const readmeIt = folder.getFilesByName("README.md");
    if (!readmeIt.hasNext()) {
      folder.createFile("README.md", TEMPLATE_README, MimeType.PLAIN_TEXT);
      created += 1;
    }

    if (created % 20 === 0 && created > 0) {
      Logger.log(`Progress: created ${created}/${BATCH_SIZE} template folders…`);
    }
  }

  Logger.log(`Done! Created ${created} new template folder(s) with README.md.`);
}

/**
 * Optional diagnostic: logs how many unused template slots with README.md remain.
 */
function checkTemplatePool() {
  const templateRoot = getOrCreateTemplateRoot_();
  const it = templateRoot.getFolders();
  let total = 0;
  let ready = 0;
  while (it.hasNext()) {
    const f = it.next();
    if (!/^event-\d+$/i.test(f.getName())) continue;
    total += 1;
    if (f.getFilesByName("README.md").hasNext()) ready += 1;
  }
  Logger.log(
    `Template pool ${templateRoot.getName()}: ${ready} ready (with README.md) / ${total} total.`
  );
}
