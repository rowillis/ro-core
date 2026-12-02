// Process designer: Rodney Willis
// The tone table, for the client. Under Node (the tests) this re-exports the
// table lib/tones.mjs derives from the controller's own status tables; in a
// browser the server answers /tones.js with that same table as a module
// (server.mjs TONES_MODULE), because lib/ and the controller are not served.
// One source either way.
export { TONES } from "../lib/tones.mjs";
