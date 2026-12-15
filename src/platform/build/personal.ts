/** Only the opt-in build served by the local PetitMaker launcher. */
export const PERSONAL = import.meta.env.VITE_PETIT_PERSONAL === '1'
  && typeof location !== 'undefined' && location.origin === 'http://127.0.0.1:47853';
