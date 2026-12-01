/**
 * Retired: this script wrote or read the old lead-capture `leads` collection.
 * This repo is now the Integration Kill Switch; it must never write a `leads`
 * collection into the sales CRM DB or touch a source DB.
 * Tests: pnpm test:killswitch
 */
console.error("This script is retired (repo is now the Integration Kill Switch). Run: pnpm test:killswitch");
process.exit(1);
