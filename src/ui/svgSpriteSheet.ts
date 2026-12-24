/**
 * Shared hidden SVG `<symbol>` sprite sheet mounted once inside `.sg-root` so repeated
 * corners, ribbons, clasps, locks, delivery icons, and skier portraits instance via `<use>`
 * instead of cloning full vector DOM subtrees.
 */

const SYMBOLS: ReadonlyArray<readonly [id: string, viewBox: string, body: string]> = [
  [
    'sg-sym-corner-vine',
    '0 0 24 44',
    '<path d="M18 6C12 6 8 9 5 15C10 13.5 14.5 11 18 6Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M9 12C6 8.5 5 5 5 3.5C8 5 10.5 8 9 12Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
      '<circle cx="4.5" cy="14" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>' +
      '<path d="M18 38C12 38 8 35 5 29C10 30.5 14.5 33 18 38Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M9 32C6 35.5 5 39 5 40.5C8 39 10.5 36 9 32Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
      '<circle cx="4.5" cy="30" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>',
  ],
  [
    'sg-sym-gift',
    '0 0 26 26',
    '<rect x="3.5" y="9.5" width="19" height="13" rx="2.5" fill="#C94534" stroke="#543620" stroke-width="1.8"/>' +
      '<rect x="2.2" y="6" width="21.6" height="4.4" rx="1.6" fill="#D95744" stroke="#543620" stroke-width="1.8"/>' +
      '<rect x="11.2" y="6" width="3.6" height="16.5" fill="#F2AD26" stroke="#543620" stroke-width="1.2"/>' +
      '<path d="M13 6C10 2.5 6 3.5 7.5 6.2M13 6C16 2.5 20 3.5 18.5 6.2" fill="none" stroke="#F2AD26" stroke-width="2.2" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-distance',
    '0 0 26 26',
    '<path d="M2.8 21.5L10.4 6.5L15.4 15.2L18.4 10.6L23.4 21.5Z" fill="#5D87A3" stroke="#543620" stroke-width="1.7" stroke-linejoin="round"/>' +
      '<path d="M10.4 6.5L12.8 10.8L11 10.2L9.9 11.4L8.6 10.1L7.3 11Z" fill="#FBF6EA"/>' +
      '<path d="M18.4 10.6L20.1 14.3L18.7 13.7L17.6 14.5L16.7 13.4Z" fill="#FBF6EA"/>' +
      '<path d="M10.2 12.2C12.2 14.2 8.2 16 11.4 17.8C13.6 19 11.8 20.5 9.2 21.5" fill="none" stroke="#F2AD26" stroke-width="2" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-bar-divider',
    '0 0 14 34',
    '<circle cx="7" cy="4.5" r="1.4" fill="#9E734B"/>' +
      '<path d="M7 9.5L9.2 12L7 14.5L4.8 12Z" fill="#4A7560" stroke="#543620" stroke-width="0.9"/>' +
      '<path d="M7 15.5L9.8 18.5L7 21.5L4.2 18.5Z" fill="#D99B38" stroke="#543620" stroke-width="1"/>' +
      '<path d="M7 22.5L9.2 25L7 27.5L4.8 25Z" fill="#4A7560" stroke="#543620" stroke-width="0.9"/>' +
      '<circle cx="7" cy="30.5" r="1.4" fill="#9E734B"/>',
  ],
  [
    'sg-sym-sunset-morning',
    '0 0 90 26',
    '<circle cx="21" cy="11.5" r="8.5" fill="#FFF7D0" opacity="0.28"/>' +
      '<circle cx="21" cy="11.5" r="5.2" fill="#FFF4C6"/>' +
      '<path d="M8 22.5H33C32.4 20.4 30.2 19.6 28.4 20.1C27.2 17.5 23.6 16.8 21.2 18.2C19.2 16.4 15.2 17.1 14 19.6C11.8 19.2 9.2 20.4 8 22.5Z" fill="#EFF7FD" opacity="0.9"/>' +
      '<path d="M48 19.5H75C74.2 17.4 72 16.6 70 17.1C68.6 14.8 65 14.2 62.6 15.5C60.6 13.9 56.6 14.3 55 16.6C52.6 16.1 49.4 17.3 48 19.5Z" fill="#DAEAF9" opacity="0.84"/>',
  ],
  [
    'sg-sym-sunset-ridge',
    '0 0 132 26',
    '<g fill="#F8FBFF">' +
      '<circle cx="9" cy="6.5" r="0.75" opacity="0.82"/><circle cx="13" cy="9.2" r="0.55" opacity="0.7"/>' +
      '<circle cx="29" cy="6" r="0.7" opacity="0.8"/><circle cx="42" cy="19.5" r="0.65" opacity="0.75"/>' +
      '<circle cx="52" cy="8.5" r="0.7" opacity="0.8"/><circle cx="78" cy="6.2" r="0.75" opacity="0.85"/>' +
      '<circle cx="88" cy="8" r="0.6" opacity="0.75"/><circle cx="97" cy="5" r="0.8" opacity="0.85"/>' +
      '<circle cx="113" cy="5.5" r="0.65" opacity="0.8"/><circle cx="127" cy="6.5" r="0.7" opacity="0.8"/>' +
      '<path d="M18 14.5L18.8 16.4L20.7 17.2L18.8 18L18 19.9L17.2 18L15.3 17.2L17.2 16.4Z" opacity="0.92"/>' +
      '<path d="M120 7.2L120.7 8.9L122.4 9.6L120.7 10.3L120 12L119.3 10.3L117.6 9.6L119.3 8.9Z" opacity="0.95"/>' +
      '</g>' +
      '<path d="M69 6.4A6.2 6.2 0 1 0 71.9 17.3A5.8 5.8 0 0 1 69 6.4Z" fill="#F9ECAC"/>' +
      '<path d="M74 26L92 12.5L97.5 16.5L108 6.5L122 17.5L132 11.5V26Z" fill="#46558B" stroke="#182046" stroke-width="1.05" stroke-linejoin="round"/>' +
      '<path d="M92 12.5L96.2 15.6L93.8 14.9L92.2 16.3L90.4 14.8L88.3 15.4Z" fill="#F1F5FF"/>' +
      '<path d="M108 6.5L114.6 11.7L111.5 10.9L109.2 12.9L106.8 10.6L103.2 11.5Z" fill="#F1F5FF"/>' +
      '<path d="M76 26L91 15.5L105 22L121 13.5L132 19.5V26Z" fill="#5E70A6" stroke="#182046" stroke-width="1.05" stroke-linejoin="round"/>',
  ],
  [
    'sg-sym-sun-rays',
    '0 0 52 52',
    '<g stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
      '<line x1="26" y1="2" x2="26" y2="6.5"/><line x1="26" y1="45.5" x2="26" y2="50"/>' +
      '<line x1="2" y1="26" x2="6.5" y2="26"/><line x1="45.5" y1="26" x2="50" y2="26"/>' +
      '<line x1="9" y1="9" x2="12.4" y2="12.4"/><line x1="39.6" y1="39.6" x2="43" y2="43"/>' +
      '<line x1="43" y1="9" x2="39.6" y2="12.4"/><line x1="12.4" y1="39.6" x2="9" y2="43"/>' +
      '</g>',
  ],
  [
    'sg-sym-delivery-sparkles',
    '0 0 64 42',
    '<g fill="#FFF8DC">' +
      '<circle cx="14" cy="30" r="1.4" opacity="0.68"/><circle cx="24" cy="22" r="1.1" opacity="0.58"/>' +
      '<circle cx="33" cy="14" r="1.5" opacity="0.72"/><circle cx="42" cy="9" r="1.1" opacity="0.55"/>' +
      '<circle cx="51" cy="24" r="1.3" opacity="0.65"/><circle cx="27" cy="35" r="1.2" opacity="0.62"/>' +
      '<path d="M40 16L41.1 18.6L43.7 19.7L41.1 20.8L40 23.4L38.9 20.8L36.3 19.7L38.9 18.6Z" opacity="0.88"/>' +
      '<path d="M21 10L21.9 12L23.9 12.9L21.9 13.8L21 15.8L20.1 13.8L18.1 12.9L20.1 12Z" opacity="0.75"/>' +
      '<path d="M48 31L48.8 32.8L50.6 33.6L48.8 34.4L48 36.2L47.2 34.4L45.4 33.6L47.2 32.8Z" opacity="0.78"/>' +
      '</g>',
  ],
  [
    'sg-sym-delivery-sun',
    '0 0 24 24',
    '<path d="M12 1.6L13.8 5.2L17.6 3.1L16.9 7L21.1 7.2L18.4 10.2L22.4 12L18.4 13.8L21.1 16.8L16.9 17L17.6 20.9L13.8 18.8L12 22.4L10.2 18.8L6.4 20.9L7.1 17L2.9 16.8L5.6 13.8L1.6 12L5.6 10.2L2.9 7.2L7.1 7L6.4 3.1L10.2 5.2Z" fill="#F4B02A" stroke="#9C5C16" stroke-width="0.9" stroke-linejoin="round"/>' +
      '<circle cx="12" cy="12" r="5.1" fill="#FFE169" stroke="#9C5C16" stroke-width="0.95"/>',
  ],
  [
    'sg-sym-cta-flourish',
    '0 0 28 24',
    '<path d="M25 12H11" stroke="#F8D88E" stroke-width="1.3" stroke-linecap="round"/>' +
      '<path d="M17 12C14 7 9 5 5 7C8 11 12 13 17 12Z" fill="#F8D88E"/>' +
      '<path d="M17 12C14 17 9 19 5 17C8 13 12 11 17 12Z" fill="#E8BA66"/>' +
      '<circle cx="23" cy="12" r="2" fill="#FBEBC2"/>',
  ],
  [
    'sg-sym-heli',
    '0 0 56 42',
    '<path d="M23 30L21 36M37 30L39 36M16 36.5H44C45.5 36.5 46.5 35.5 47 34.2" fill="none" stroke="#543620" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M16 36.5H44" fill="none" stroke="#F4BE42" stroke-width="0.9" stroke-linecap="round"/>' +
      '<path d="M22 20L8 17.5L5.5 13.5L9.5 13.8L12 17L22 17.5Z" fill="#EBA62B" stroke="#543620" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<circle cx="7.5" cy="17.5" r="2.2" fill="#FFF8E6" stroke="#543620" stroke-width="1.2"/>' +
      '<line x1="31" y1="7" x2="31" y2="13" stroke="#543620" stroke-width="2" stroke-linecap="round"/>' +
      '<rect x="12" y="5.5" width="38" height="2.4" rx="1.2" fill="#FFE07D" stroke="#543620" stroke-width="1.2"/>' +
      '<circle cx="31" cy="6.7" r="1.8" fill="#EBA62B" stroke="#543620" stroke-width="1.1"/>' +
      '<path d="M19 20.5C19 14.5 24 12 31.5 12C39 12 44.5 16 44.5 22.5C44.5 27.8 40 31 32 31H24.5C20.8 31 19 26.5 19 20.5Z" fill="#F5BE40" stroke="#543620" stroke-width="1.7" stroke-linejoin="round"/>' +
      '<path d="M23.5 15C26.5 13.4 33 13.2 37.5 14.8" fill="none" stroke="#FFE99A" stroke-width="1.8" stroke-linecap="round"/>' +
      '<path d="M40.5 17.2C42.2 18.6 43 20.5 43 22.5H39.8C39.8 20.5 39.8 18.6 40.5 17.2Z" fill="#FFF8E6" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<circle cx="31.5" cy="21.5" r="5.6" fill="#FFF8E6" stroke="#543620" stroke-width="1.4"/>' +
      '<path d="M31.5 18V21.5L34 22.8" fill="none" stroke="#543620" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="31.5" cy="21.5" r="0.9" fill="#543620"/>' +
      '<path d="M46.5 12.5L47.3 14.4L49.2 15.2L47.3 16L46.5 17.9L45.7 16L43.8 15.2L45.7 14.4Z" fill="#FFFDF4" stroke="#E5A228" stroke-width="0.6" stroke-linejoin="round"/>',
  ],
  [
    'sg-sym-cover-corner',
    '0 0 64 64',
    '<g fill="none" stroke="#D9B467" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M4 58V14C4 8.5 8.5 4 14 4H58"/><path d="M10 48V18C10 13.5 13.5 10 18 10H48"/>' +
      '<path d="M14 26C19 21 21 19 26 14"/><path d="M18 18C22 20 26 24 28 28"/>' +
      '<path d="M14 38C18 35 20 31 20 26"/><path d="M38 14C35 18 31 20 26 20"/>' +
      '<path d="M34 10L39 15M38 9L42 13M42 9L45 12" stroke="#6E9E82" stroke-width="1.5"/>' +
      '<path d="M10 34L15 39M9 38L13 42M9 42L12 45" stroke="#6E9E82" stroke-width="1.5"/>' +
      '<g transform="translate(18,18)" stroke="#EED08B" stroke-width="1.2">' +
      '<line x1="-6" y1="0" x2="6" y2="0"/><line x1="0" y1="-6" x2="0" y2="6"/>' +
      '<line x1="-4.2" y1="-4.2" x2="4.2" y2="4.2"/><line x1="-4.2" y1="4.2" x2="4.2" y2="-4.2"/>' +
      '</g></g>',
  ],
  [
    'sg-sym-cover-keyhole',
    '0 0 64 80',
    '<path d="M2 10H36C48 10 56 19 56 31V49C56 61 48 70 36 70H2Z" fill="#C69A4A" stroke="#4C3213" stroke-width="2.4" stroke-linejoin="round"/>' +
      '<path d="M4 12H36C46.5 12 53.5 19.5 54 29H4Z" fill="#DFBE71" opacity="0.72"/>' +
      '<path d="M4 51H54C53.5 60.5 46.5 68 36 68H4Z" fill="#8C6429" opacity="0.58"/>' +
      '<path d="M8 16H35C44 16 50 22.5 50 32V48C50 57.5 44 64 35 64H8" fill="none" stroke="#F4DF9F" stroke-width="1.2" opacity="0.72"/>' +
      '<circle cx="14" cy="21" r="2.2" fill="#6E4D1F"/><circle cx="14" cy="59" r="2.2" fill="#6E4D1F"/>' +
      '<circle cx="33" cy="34" r="6.5" fill="#3A2510" stroke="#F4DF9F" stroke-width="1"/>' +
      '<path d="M29.6 38L27.8 53H38.2L36.4 38Z" fill="#3A2510"/>',
  ],
  [
    'sg-sym-cover-strap',
    '0 0 112 36',
    '<path d="M2 6H48C56 6 62 11 66 13C72 15.5 82 10 88 18C82 26 72 20.5 66 23C62 25 56 30 48 30H2Z" fill="#C39444" stroke="#4A3012" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M4 8H48C54 8 59 11.5 63 13.5H4Z" fill="#E6C374" opacity="0.75"/>' +
      '<path d="M4 22H63C59 24.5 54 28 48 28H4Z" fill="#865E24" opacity="0.58"/>' +
      '<path d="M6 11H46C52 11 57 14.5 61 16.5C64 18 68 18 72 18C68 18 64 18 61 19.5C57 21.5 52 25 46 25H6" fill="none" stroke="#F8E7B2" stroke-width="1.1" opacity="0.7"/>' +
      '<circle cx="16" cy="18" r="2.6" fill="#5E4016"/><circle cx="34" cy="18" r="2.2" fill="#5E4016"/>' +
      '<circle cx="48" cy="18" r="3" fill="#EBD08A" stroke="#5E4016" stroke-width="1.2"/>' +
      '<circle cx="96" cy="18" r="9.5" fill="#C39444" stroke="#4A3012" stroke-width="2"/>' +
      '<circle cx="96" cy="18" r="4.5" fill="#F8E7B2" stroke="#5E4016" stroke-width="1.1"/>',
  ],
  [
    'sg-sym-book-bough',
    '0 0 120 96',
    '<g stroke="#4E341F" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round">' +
      '<path d="M8 82C22 50 48 26 98 14" fill="none" stroke="#5C3D24" stroke-width="2.2"/>' +
      '<path d="M18 64C20 48 28 36 38 28C32 42 28 54 18 64Z" fill="#467257"/>' +
      '<path d="M36 42C44 26 56 18 70 14C60 28 48 36 36 42Z" fill="#59896B"/>' +
      '<path d="M52 28C66 24 82 24 96 30C80 34 66 34 52 28Z" fill="#3D684E"/>' +
      '<path d="M16 48C8 34 10 20 18 12C22 24 22 36 16 48Z" fill="#3B634A"/>' +
      '<path d="M30 22C24 16 26 8 34 8C36 14 40 16 44 16C40 22 36 24 30 22Z" fill="#336243"/>' +
      '<path d="M12 68C6 60 8 52 16 52C18 58 22 60 26 60C22 66 18 68 12 68Z" fill="#336243"/>' +
      '<g transform="translate(26,40) rotate(-32)"><ellipse cx="0" cy="0" rx="8.5" ry="12" fill="#8D5B34"/>' +
      '<path d="M-6 -6L0 -1L6 -6M-7 0L0 5L7 0M-6 6L0 10L6 6" fill="none" stroke="#533219" stroke-width="1.3"/>' +
      '<path d="M-4 -8Q0 -5 4 -8M-5 -2Q0 1 5 -2M-4 4Q0 7 4 4" fill="none" stroke="#C59262" stroke-width="0.9" opacity="0.7"/></g>' +
      '<path d="M58 14C78 8 98 10 112 22C102 18 92 20 88 26" fill="none" stroke="#9B754B" stroke-width="1.2"/>' +
      '<path d="M12 76C8 84 12 90 20 92" fill="none" stroke="#9B754B" stroke-width="1.2"/>' +
      '<circle cx="42" cy="19" r="3.4" fill="#B93B30"/><circle cx="48" cy="24" r="3.1" fill="#CA493B"/>' +
      '<circle cx="38" cy="25" r="2.9" fill="#A63026"/><circle cx="20" cy="59" r="3.1" fill="#B93B30"/>' +
      '<circle cx="25" cy="64" r="2.7" fill="#CA493B"/>' +
      '<ellipse cx="55" cy="19" rx="5" ry="2" fill="#FBF8EE" stroke="none" opacity="0.88"/>' +
      '<ellipse cx="29" cy="31" rx="4.2" ry="1.8" fill="#FBF8EE" stroke="none" opacity="0.85"/></g>',
  ],
  [
    'sg-sym-ribbon',
    '0 0 380 68',
    '<path d="M2 22L44 18V54L4 58L19 40Z" fill="#DFC89E" stroke="#6B4728" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M378 22L336 18V54L376 58L361 40Z" fill="#DFC89E" stroke="#6B4728" stroke-width="2" stroke-linejoin="round"/>' +
      '<path d="M44 18L56 26L44 54Z" fill="#B8996C" stroke="#6B4728" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M336 18L324 26L336 54Z" fill="#B8996C" stroke="#6B4728" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M40 16C116 4 264 4 340 16L342 54C264 42 116 42 38 54Z" fill="#FAF1DC" stroke="#6B4728" stroke-width="2.4" stroke-linejoin="round"/>' +
      '<path d="M48 21C118 10 262 10 332 21" fill="none" stroke="#CFAF82" stroke-width="1.2" stroke-linecap="round"/>' +
      '<path d="M47 48C118 37 262 37 333 48" fill="none" stroke="#CFAF82" stroke-width="1.2" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-lock',
    '0 0 28 32',
    '<path d="M8.5 14V9.5C8.5 6.2 11 4 14 4C17 4 19.5 6.2 19.5 9.5V14" fill="none" stroke="#5A4024" stroke-width="2.8" stroke-linecap="round"/>' +
      '<rect x="5" y="13" width="18" height="15" rx="3" fill="#CFA15A" stroke="#5A4024" stroke-width="2"/>' +
      '<path d="M7.5 15.5H20.5" stroke="#F6E2AE" stroke-width="1.2" opacity="0.75"/>' +
      '<circle cx="14" cy="19.5" r="2.2" fill="#462C14"/><path d="M13 20.5L12.5 24.5H15.5L15 20.5Z" fill="#462C14"/>',
  ],
  [
    'sg-sym-endless-stamp',
    '0 0 64 48',
    '<rect x="0" y="0" width="64" height="48" fill="#89BEDF"/><circle cx="48" cy="12" r="7" fill="#FFE6A4" opacity="0.9"/>' +
      '<path d="M0 38L16 18L28 30L42 12L64 38V48H0Z" fill="#5A83A1" stroke="#364D60" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M16 18L22 25L18.5 23.5L16 26L13.5 23.5L10 25Z" fill="#FBF8F0"/>' +
      '<path d="M42 12L49 21L45 19.5L42 22.5L39 19.5L35 21Z" fill="#FBF8F0"/>' +
      '<path d="M0 40C18 34 40 36 64 42V48H0Z" fill="#F5F0E3"/>' +
      '<path d="M22 36C27 33 34 39 39 36" fill="none" stroke="#C47A38" stroke-width="2" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-gear',
    '0 0 28 28',
    '<path d="M14 2.5L16 5.2L19.2 4.3L19.7 7.6L23 8.4L21.9 11.6L24.5 14L21.9 16.4L23 19.6L19.7 20.4L19.2 23.7L16 22.8L14 25.5L12 22.8L8.8 23.7L8.3 20.4L5 19.6L6.1 16.4L3.5 14L6.1 11.6L5 8.4L8.3 7.6L8.8 4.3L12 5.2Z" fill="#8C6239" stroke="#472D17" stroke-width="1.4" stroke-linejoin="round"/>' +
      '<circle cx="14" cy="14" r="4.4" fill="#EFE0C2" stroke="#472D17" stroke-width="1.5"/>',
  ],
  [
    'sg-sym-open-book',
    '0 0 24 20',
    '<path d="M2 4C5 2.5 9 3 12 5C15 3 19 2.5 22 4V16C19 14.5 15 15 12 17C9 15 5 14.5 2 16Z" fill="#FBF3E0" stroke="#5A391E" stroke-width="1.7" stroke-linejoin="round"/>' +
      '<line x1="12" y1="5" x2="12" y2="17" stroke="#5A391E" stroke-width="1.5"/>' +
      '<path d="M5 7.5H9.5M5 10.5H9.5M14.5 7.5H19M14.5 10.5H19" stroke="#9B754B" stroke-width="1.1" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-cover-back',
    '0 0 120 96',
    '<g stroke="#4E341F" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M40 22C62 7 88 8 111 19" fill="none" stroke="#8C6239" stroke-width="1.35"/>' +
      '<path d="M72 12C82 9 92 12 96 20" fill="none" stroke="#9B754B" stroke-width="1.15"/>' +
      '<path d="M18 54C9 68 11 83 22 91" fill="none" stroke="#8C6239" stroke-width="1.35"/>' +
      '<path d="M17 70C14 78 16 84 22 86" fill="none" stroke="#9B754B" stroke-width="1.1"/>' +
      '<path d="M32 63C28 73 22 79 14 79" fill="none" stroke="#9B754B" stroke-width="1.1"/>' +
      '<path d="M38 35C54 24 72 18 89 17" fill="none" stroke="#5C3D24" stroke-width="2.1"/>' +
      '<g stroke="#32503D" stroke-width="1.35">' +
      '<path d="M48 28L46 13M52 26L56 10M56 24L64 11M62 22L72 12M68 20L80 12M75 18L88 14" fill="none"/>' +
      '<path d="M51 30L61 24M58 27L70 23M66 24L79 22M74 21L87 21" fill="none" stroke="#4F7E62"/>' +
      '<path d="M45 31L40 19M41 32L32 23" fill="none" stroke="#3E6B50"/></g>' +
      '<path d="M44 33C45 20 53 12 63 10C57 20 51 28 44 33Z" fill="#467257" stroke-width="1.1"/>' +
      '<path d="M56 28C63 17 74 12 86 13C76 21 66 26 56 28Z" fill="#59896B" stroke-width="1.1"/>' +
      '<path d="M62 30C71 24 81 24 91 28C80 32 71 33 62 30Z" fill="#3D684E" stroke-width="1.1"/>' +
      '<ellipse cx="64" cy="18" rx="4.2" ry="1.6" fill="#FBF8EE" stroke="none" opacity="0.88"/>' +
      '<ellipse cx="47" cy="24" rx="3.4" ry="1.3" fill="#FBF8EE" stroke="none" opacity="0.84"/>' +
      '<circle cx="43" cy="21" r="3.4" fill="#B93B30" stroke-width="1.2"/><circle cx="49" cy="26" r="3.1" fill="#CA493B" stroke-width="1.2"/>' +
      '<circle cx="38" cy="27" r="2.7" fill="#A63026" stroke-width="1.15"/><circle cx="42" cy="19.8" r="0.9" fill="#F6C5BC" stroke="none"/>' +
      '<circle cx="48" cy="24.8" r="0.85" fill="#F6C5BC" stroke="none"/>' +
      '<path d="M12 46C17 39 27 32 39 26C41 25 43.2 26.5 42.6 28.8L40.4 37.8C58.5 34.8 75.5 39.2 80.6 50.8C85.2 61.2 79.4 72.2 68.5 74.2C61.2 75.5 55.2 70.6 56.2 64.6C56.9 60.4 60.8 58 64.5 59.4C67.4 60.5 68.4 63.8 66.8 65.8C65.4 67.5 63.2 67.2 62.5 65.6C61.8 64.2 63.2 63 64.2 63.6C64.2 61.4 61.2 60.8 59.8 63.1C58.2 65.8 60.8 69.8 65.8 69.4C72.4 68.8 75.8 61.8 72.6 55.2C68.6 46.8 54.6 44.2 38.6 49.4L40.8 58.6C41.4 61 39 62.8 36.8 61.6C26.5 56.2 17.5 51.6 12 46Z" fill="#D59A46" stroke="#4A2E16" stroke-width="2.2"/>' +
      '<path d="M15.8 46.2C21.2 50.6 29.2 55 37.2 59.1L35.4 51.2C35.1 49.9 35.8 48.6 37 48.2C53.6 42.6 69.6 44.8 74.8 54.5C77.4 59.4 76.2 65.4 72.5 68.8C78.4 66.4 81.2 59.2 78.2 52.2C73.8 42.2 58.4 37.6 40.6 41.2L38.2 31.2L39.6 44.2C30.8 45.2 21.8 45.8 15.8 46.2Z" fill="#9E6A30" opacity="0.58" stroke="none"/>' +
      '<path d="M16.5 44.4C22.4 38.4 30.8 32.8 39.2 28.8" fill="none" stroke="#F4D384" stroke-width="1.8"/>' +
      '<path d="M40.6 40.4C56.6 37.4 72.4 40.8 77.6 51.2C80.8 57.6 78.6 66.4 71.2 70.6" fill="none" stroke="#F4D384" stroke-width="1.45" opacity="0.88"/>' +
      '<path d="M23 46C38 41.2 56 39.4 68.5 46.5" fill="none" stroke="#5A361A" stroke-width="1.25" stroke-dasharray="1 5"/>' +
      '<circle cx="29.5" cy="44.8" r="2.2" fill="#F2CE7D" stroke="#5A361A" stroke-width="1.05"/>' +
      '<circle cx="65.2" cy="64.8" r="1.5" fill="#F2CE7D" stroke="#5A361A" stroke-width="0.9"/></g>',
  ],
  [
    'sg-sym-bookmark-cord',
    '0 0 80 76',
    '<path d="M28 0C30 22 36 38 40 50C44 38 50 22 52 0" fill="none" stroke="#8C663F" stroke-width="6.5" stroke-linecap="round"/>' +
      '<path d="M28 0C30 22 36 38 40 50C44 38 50 22 52 0" fill="none" stroke="#C8A373" stroke-width="2.4" stroke-dasharray="5 4" stroke-linecap="round"/>' +
      '<ellipse cx="40" cy="54" rx="11" ry="8" fill="#8C663F" stroke="#4D3117" stroke-width="1.5"/>' +
      '<ellipse cx="40" cy="54" rx="5.5" ry="3.8" fill="#C9A26B" stroke="#4D3117" stroke-width="1"/>',
  ],
  [
    'sg-sym-bookmark-tassel',
    '0 0 60 66',
    '<path d="M30 0V16" stroke="#8C663F" stroke-width="4" stroke-linecap="round"/>' +
      '<rect x="22" y="13" width="16" height="8" rx="3" fill="#B98E55" stroke="#4D3117" stroke-width="1.5"/>' +
      '<path d="M23 21L13 58C20 62 40 62 47 58L37 21Z" fill="#C7A26B" stroke="#5A3A1B" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M26 22L20 59M30 22V60M34 22L40 59" stroke="#8D663A" stroke-width="1.2" stroke-linecap="round"/>',
  ],
  [
    'sg-sym-bookmark-corner',
    '0 0 42 42',
    '<path d="M4 38V12C4 7.5 7.5 4 12 4H38" fill="none" stroke="#8D663E" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M8 22C13 18 18 13 22 8" fill="none" stroke="#4B7558" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M10 15C14 14 17 17 16 21C12 20 9 18 10 15Z" fill="#528264" stroke="#4A321D" stroke-width="0.9"/>' +
      '<circle cx="10" cy="10" r="2.2" fill="#B93B30" stroke="#4A321D" stroke-width="0.9"/>' +
      '<circle cx="24" cy="8" r="1.6" fill="#C98D3E"/><circle cx="8" cy="24" r="1.6" fill="#C98D3E"/>',
  ],
  [
    'sg-sym-controls-tilt',
    '0 0 180 78',
    '<g transform="translate(52,40) rotate(-18)"><rect x="-15" y="-25" width="30" height="50" rx="5" fill="#463E38" stroke="#2C221A" stroke-width="1.8"/>' +
      '<rect x="-12" y="-20" width="24" height="39" rx="2" fill="#DCECF6"/><path d="M-12 6L-2 -6L12 10V19H-12Z" fill="#7D9FB5"/><circle cx="0" cy="22" r="1.6" fill="#A99E93"/></g>' +
      '<path d="M68 18C84 10 96 10 112 18" fill="none" stroke="#B77832" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M72 13L66 19L74 21M108 13L114 19L106 21" fill="none" stroke="#B77832" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<g transform="translate(128,40) rotate(18)"><rect x="-15" y="-25" width="30" height="50" rx="5" fill="#463E38" stroke="#2C221A" stroke-width="1.8"/>' +
      '<rect x="-12" y="-20" width="24" height="39" rx="2" fill="#DCECF6"/><path d="M-12 6L2 -8L12 10V19H-12Z" fill="#7D9FB5"/><circle cx="0" cy="22" r="1.6" fill="#A99E93"/></g>',
  ],
  [
    'sg-sym-controls-touch',
    '0 0 180 78',
    '<rect x="34" y="10" width="112" height="58" rx="8" fill="#463E38" stroke="#2C221A" stroke-width="2"/>' +
      '<rect x="42" y="15" width="96" height="48" rx="3" fill="#DFEFF7"/>' +
      '<path d="M42 52C64 36 86 30 90 15C96 30 114 38 138 52V63H42Z" fill="#F8F4EA"/>' +
      '<path d="M72 63L86 24M108 63L94 24" stroke="#9CC0D4" stroke-width="1.5"/>' +
      '<path d="M62 40H118" stroke="#B77832" stroke-width="2.8" stroke-linecap="round"/>' +
      '<path d="M68 34L60 40L68 46M112 34L120 40L112 46" fill="none" stroke="#B77832" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="90" cy="40" r="8" fill="rgba(232,175,86,0.38)" stroke="#B77832" stroke-width="1.4"/>' +
      '<circle cx="90" cy="40" r="3.5" fill="#C24B36"/>',
  ],
  [
    'sg-sym-controls-keyboard',
    '0 0 180 74',
    '<rect x="64" y="8" width="52" height="20" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
      '<rect x="66" y="10" width="48" height="14" rx="3" fill="#FFFDF6"/>' +
      '<rect x="44" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
      '<rect x="76" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
      '<rect x="108" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
      '<path d="M90 13L85 21H95Z" fill="#6B4728"/><path d="M62 48L54 43V53Z" fill="#B74A33"/>' +
      '<path d="M90 54L85 44H95Z" fill="#3C6B82"/><path d="M118 48L126 43V53Z" fill="#B74A33"/>',
  ],
  [
    'sg-sym-skier-fox',
    '0 0 40 40',
    '<circle cx="20" cy="21" r="16.5" fill="#F2E2BF" stroke="#CBB389" stroke-width="1"/>' +
      '<path d="M8.5 37.5C10 31.5 14 29 20 29C26 29 30 31.5 31.5 37.5Z" fill="#3B6E7D" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M12.5 29.2C15 31.8 25 31.8 27.5 29.2L26.8 34C23.6 35.8 16.4 35.8 13.2 34Z" fill="#D89238" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M15.5 30.8V34.6M20 31.2V35.1M24.5 30.8V34.6" stroke="#3B6E7D" stroke-width="1.4" stroke-linecap="round"/>' +
      '<path d="M10.5 18.2L8.4 6.5L16.5 12.2Z" fill="#D16434" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M9.6 11.4L8.6 7L12.6 9.8Z" fill="#3B2618"/>' +
      '<path d="M29.5 18.2L31.6 6.5L23.5 12.2Z" fill="#D16434" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M30.4 11.4L31.4 7L27.4 9.8Z" fill="#3B2618"/>' +
      '<path d="M10 19.5C10 13.8 14.4 10.6 20 10.6C25.6 10.6 30 13.8 30 19.5C30 25 24.5 29.2 20 29.8C15.5 29.2 10 25 10 19.5Z" fill="#D46634" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M10.6 21.4C13.2 21.8 15.8 24.4 20 29.3C24.2 24.4 26.8 21.8 29.4 21.4C28.2 25.6 23.6 29.2 20 29.7C16.4 29.2 11.8 25.6 10.6 21.4Z" fill="#FAF0DC" stroke="#3B2618" stroke-width="1.3" stroke-linejoin="round"/>' +
      '<rect x="10.2" y="11.2" width="19.6" height="5.4" rx="2.6" fill="#46505A" stroke="#3B2618" stroke-width="1.4"/>' +
      '<rect x="12" y="12.2" width="6.6" height="3.4" rx="1.4" fill="#89C6DE" stroke="#3B2618" stroke-width="1"/>' +
      '<rect x="21.4" y="12.2" width="6.6" height="3.4" rx="1.4" fill="#89C6DE" stroke="#3B2618" stroke-width="1"/>' +
      '<circle cx="15.4" cy="20.4" r="1.4" fill="#3B2618"/><circle cx="24.6" cy="20.4" r="1.4" fill="#3B2618"/>' +
      '<circle cx="15.8" cy="19.9" r="0.45" fill="#FFFDF7"/><circle cx="25" cy="19.9" r="0.45" fill="#FFFDF7"/>' +
      '<ellipse cx="20" cy="25.6" rx="1.9" ry="1.4" fill="#3B2618"/>',
  ],
  [
    'sg-sym-skier-badger',
    '0 0 40 40',
    '<circle cx="20" cy="21" r="16.5" fill="#F2E7D0" stroke="#CBB389" stroke-width="1"/>' +
      '<path d="M8.5 37.5C10 31.2 14 29 20 29C26 29 30 31.2 31.5 37.5Z" fill="#6F5B48" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M11 32.5H29M10 35.2H30" stroke="#E8DAC1" stroke-width="1.7" stroke-linecap="round"/>' +
      '<path d="M13 30.2C15.8 32 24.2 32 27 30.2" fill="none" stroke="#B64738" stroke-width="1.8" stroke-linecap="round"/>' +
      '<circle cx="10.8" cy="15.5" r="2.8" fill="#6A5A4A" stroke="#3B2618" stroke-width="1.5"/>' +
      '<circle cx="29.2" cy="15.5" r="2.8" fill="#6A5A4A" stroke="#3B2618" stroke-width="1.5"/>' +
      '<ellipse cx="20" cy="22.4" rx="10.2" ry="8.4" fill="#F7EFE0" stroke="#3B2618" stroke-width="1.6"/>' +
      '<path d="M13.2 16.4C12.3 19.6 13.1 23.4 15.2 25.8L17.4 24.5C16.2 22.2 16.1 19.2 16.9 16.4Z" fill="#332B26"/>' +
      '<path d="M26.8 16.4C27.7 19.6 26.9 23.4 24.8 25.8L22.6 24.5C23.8 22.2 23.9 19.2 23.1 16.4Z" fill="#332B26"/>' +
      '<circle cx="15.2" cy="20.6" r="1.2" fill="#FFFDF7"/><circle cx="24.8" cy="20.6" r="1.2" fill="#FFFDF7"/>' +
      '<ellipse cx="20" cy="26.2" rx="2.2" ry="1.5" fill="#3B2618"/>' +
      '<path d="M10.4 16.5C11.2 10 14.8 7.2 20 7.2C25.2 7.2 28.8 10 29.6 16.5Z" fill="#C46B3C" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M11.6 13.4H28.4" stroke="#F0E2C8" stroke-width="2.2"/>' +
      '<rect x="9.8" y="14.8" width="20.4" height="3.6" rx="1.7" fill="#E8DAC1" stroke="#3B2618" stroke-width="1.5"/>' +
      '<circle cx="20" cy="5.6" r="2.7" fill="#F5EBDA" stroke="#3B2618" stroke-width="1.5"/>',
  ],
  [
    'sg-sym-skier-jackalope',
    '0 0 40 40',
    '<circle cx="20" cy="21" r="16.5" fill="#EEF2E3" stroke="#BCC6A8" stroke-width="1"/>' +
      '<path d="M9 37.5C10.5 31.8 14.5 29.2 20 29.2C25.5 29.2 29.5 31.8 31 37.5Z" fill="#637E61" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M12.5 29.2C15.2 31.6 24.8 31.6 27.5 29.2L26.8 33.8C23.6 35.4 16.4 35.4 13.2 33.8Z" fill="#B83E35" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M13.8 16.2L9.8 5.4C9.4 4.1 11.6 3.7 12.6 5L17 14.4Z" fill="#9A7C5C" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M26.2 16.2L30.2 5.4C30.6 4.1 28.4 3.7 27.4 5L23 14.4Z" fill="#9A7C5C" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M17.5 14.8L15.4 7.8M16.2 10.8L13.5 9.2M16.8 12.1L18.6 9.5" fill="none" stroke="#6E4E33" stroke-width="1.9" stroke-linecap="round"/>' +
      '<path d="M22.5 14.8L24.6 7.8M23.8 10.8L26.5 9.2M23.2 12.1L21.4 9.5" fill="none" stroke="#6E4E33" stroke-width="1.9" stroke-linecap="round"/>' +
      '<ellipse cx="20" cy="22.8" rx="8.6" ry="7.8" fill="#9B7E5E" stroke="#3B2618" stroke-width="1.6"/>' +
      '<ellipse cx="20" cy="25.6" rx="5.2" ry="3.4" fill="#E3D2BA"/>' +
      '<rect x="12.2" y="15.2" width="15.6" height="4.8" rx="2.3" fill="#46505B" stroke="#3B2618" stroke-width="1.4"/>' +
      '<rect x="13.6" y="16.1" width="5.2" height="3" rx="1.2" fill="#97C9D9"/><rect x="21.2" y="16.1" width="5.2" height="3" rx="1.2" fill="#97C9D9"/>' +
      '<circle cx="16.2" cy="22.4" r="1.25" fill="#3B2618"/><circle cx="23.8" cy="22.4" r="1.25" fill="#3B2618"/>' +
      '<ellipse cx="20" cy="25.2" rx="1.6" ry="1.1" fill="#633D36"/>',
  ],
  [
    'sg-sym-skier-gnome',
    '0 0 40 40',
    '<circle cx="20" cy="21" r="16.5" fill="#EAF1F4" stroke="#B7C8D2" stroke-width="1"/>' +
      '<path d="M8.5 37.5C10 31.4 14 29 20 29C26 29 30 31.4 31.5 37.5Z" fill="#4B748B" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M11 20.6C11 28.8 14.8 34.8 20 35.4C25.2 34.8 29 28.8 29 20.6Z" fill="#FAF6ED" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<rect x="13.2" y="17.8" width="13.6" height="4.8" rx="2.4" fill="#F2C6AE"/>' +
      '<circle cx="16.2" cy="19.6" r="1.1" fill="#3B2618"/><circle cx="23.8" cy="19.6" r="1.1" fill="#3B2618"/>' +
      '<circle cx="14.5" cy="21.4" r="1.4" fill="#E69A8A" opacity="0.75"/><circle cx="25.5" cy="21.4" r="1.4" fill="#E69A8A" opacity="0.75"/>' +
      '<circle cx="20" cy="21.4" r="2.5" fill="#E28D78" stroke="#3B2618" stroke-width="1.4"/>' +
      '<path d="M13.8 24C15.6 22.3 18.2 23 20 24.5C21.8 23 24.4 22.3 26.2 24C24.4 26 21.8 26.2 20 25C18.2 26.2 15.6 26 13.8 24Z" fill="#FFFDF7" stroke="#3B2618" stroke-width="1.3" stroke-linejoin="round"/>' +
      '<path d="M10 18.4L20 3.8L30 18.4Z" fill="#BE3F32" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M13.2 13.6L16.6 11.8L20 13.8L23.4 11.8L26.8 13.6" fill="none" stroke="#F7EEDB" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<rect x="9.6" y="16.4" width="20.8" height="2.9" rx="1.4" fill="#F7EEDB" stroke="#3B2618" stroke-width="1.4"/>',
  ],
  [
    'sg-sym-skier-nutcracker',
    '0 0 40 40',
    '<path d="M7.5 8.5H32.5V22.5C32.5 30.8 25.8 35.6 20 37.5C14.2 35.6 7.5 30.8 7.5 22.5Z" fill="#E7F1F6" stroke="#A8C4D4" stroke-width="1.3" stroke-linejoin="round"/>' +
      '<path d="M9.5 35.8C11 30.8 14.8 28.8 20 28.8C25.2 28.8 29 30.8 30.5 35.8C27.2 37 23.4 37.6 20 37.6C16.6 37.6 12.8 37 9.5 35.8Z" fill="#C44133" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<path d="M14 31.8H26" stroke="#E5B74E" stroke-width="2.2" stroke-linecap="round"/>' +
      '<circle cx="11.5" cy="30.2" r="2.2" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/><circle cx="28.5" cy="30.2" r="2.2" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/>' +
      '<rect x="9.6" y="16.2" width="4" height="9.2" rx="1.8" fill="#E8EDF2" stroke="#3B2618" stroke-width="1.4"/>' +
      '<rect x="26.4" y="16.2" width="4" height="9.2" rx="1.8" fill="#E8EDF2" stroke="#3B2618" stroke-width="1.4"/>' +
      '<rect x="12.6" y="15.2" width="14.8" height="14" rx="3" fill="#F4D7B7" stroke="#3B2618" stroke-width="1.6"/>' +
      '<circle cx="15.6" cy="21.6" r="1.6" fill="#E07C6E"/><circle cx="24.4" cy="21.6" r="1.6" fill="#E07C6E"/>' +
      '<circle cx="16.5" cy="19" r="1.15" fill="#3B2618"/><circle cx="23.5" cy="19" r="1.15" fill="#3B2618"/>' +
      '<rect x="17.4" y="24.2" width="5.2" height="5.6" rx="1" fill="#FAF5EA" stroke="#3B2618" stroke-width="1.4"/>' +
      '<line x1="17.8" y1="26.3" x2="22.2" y2="26.3" stroke="#3B2618" stroke-width="1.1"/>' +
      '<path d="M13.5 22.8C15.6 21.8 18 22.4 20 23.6C22 22.4 24.4 21.8 26.5 22.8C25 24.5 22.4 24.7 20 23.7C17.6 24.7 15 24.5 13.5 22.8Z" fill="#FAF5EA" stroke="#3B2618" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M12.2 15.4L11.2 4.8H28.8L27.8 15.4Z" fill="#2E3B4A" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<rect x="11.8" y="13" width="16.4" height="2.4" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/>' +
      '<circle cx="20" cy="9" r="1.9" fill="#E5B74E"/>',
  ],
  [
    'sg-sym-skier-clockwork',
    '0 0 40 40',
    '<circle cx="20" cy="21" r="16.5" fill="#F8E9C8" stroke="#D7BA84" stroke-width="1"/>' +
      '<path d="M8.5 37.5C10 31.4 14 29 20 29C26 29 30 31.4 31.5 37.5Z" fill="#B88E56" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<circle cx="20" cy="34" r="3" fill="#E6B24E" stroke="#3B2618" stroke-width="1.3"/><circle cx="20" cy="34" r="1.1" fill="#3B2618"/>' +
      '<rect x="8.6" y="19.2" width="3" height="5" rx="1" fill="#9A6E36" stroke="#3B2618" stroke-width="1.4"/>' +
      '<rect x="28.4" y="19.2" width="3" height="5" rx="1" fill="#9A6E36" stroke="#3B2618" stroke-width="1.4"/>' +
      '<circle cx="20" cy="21.6" r="9.1" fill="#D5A65A" stroke="#3B2618" stroke-width="1.6"/>' +
      '<circle cx="20" cy="22" r="6.6" fill="#F8F1DE" stroke="#3B2618" stroke-width="1.5"/>' +
      '<circle cx="17.2" cy="20.6" r="1.5" fill="#E9B84A" stroke="#3B2618" stroke-width="1.1"/>' +
      '<circle cx="22.8" cy="20.6" r="1.5" fill="#E9B84A" stroke="#3B2618" stroke-width="1.1"/>' +
      '<line x1="17.4" y1="24.5" x2="22.6" y2="24.5" stroke="#3B2618" stroke-width="1.3" stroke-linecap="round"/>' +
      '<line x1="19" y1="23.6" x2="19" y2="25.4" stroke="#3B2618" stroke-width="1"/><line x1="21" y1="23.6" x2="21" y2="25.4" stroke="#3B2618" stroke-width="1"/>' +
      '<path d="M11.2 16.5C11.8 10.2 15.2 7.2 20 7.2C24.8 7.2 28.2 10.2 28.8 16.5Z" fill="#B88E56" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path d="M10.2 15.8C13.6 14.3 26.4 14.3 29.8 15.8L28.8 17.5C25 16.2 15 16.2 11.2 17.5Z" fill="#8C6232" stroke="#3B2618" stroke-width="1.4" stroke-linejoin="round"/>' +
      '<circle cx="20" cy="6.2" r="1.5" fill="#E6B24E" stroke="#3B2618" stroke-width="1.2"/>',
  ],
];

const VIEWBOX_BY_ID: Readonly<Record<string, string>> = Object.fromEntries(
  SYMBOLS.map(([id, vb]) => [id, vb]),
);

export const SVG_SPRITE_SHEET_HTML =
  '<svg class="sg-svg-sprite" width="0" height="0" aria-hidden="true"><defs>' +
  SYMBOLS.map(([id, vb, body]) => `<symbol id="${id}" viewBox="${vb}">${body}</symbol>`).join('') +
  '</defs></svg>';

export function svgUse(symbolId: string, viewBox = VIEWBOX_BY_ID[symbolId] ?? '0 0 24 24'): string {
  return `<svg viewBox="${viewBox}" aria-hidden="true"><use href="#${symbolId}"/></svg>`;
}

/**
 * Kept inline (not `<use>`) because `TopBarView` mutates `.sg-sun-*` fill/stroke attributes
 * directly via `querySelector`/`setAttribute` as the sun glides across the twilight palette.
 */
export const SUN_EMBLEM_SVG =
  '<svg viewBox="0 0 40 40" aria-hidden="true">' +
  '<path class="sg-sun-rays-outer" stroke-width="1.1" stroke-linejoin="round" d="M20 2L22.6 8.3L29.1 4.5L27.9 11.2L35.5 11L30.9 16.2L37.8 20L30.9 23.8L35.5 29L27.9 28.8L29.1 35.5L22.6 31.7L20 38L17.4 31.7L10.9 35.5L12.1 28.8L4.5 29L9.1 23.8L2.2 20L9.1 16.2L4.5 11L12.1 11.2L10.9 4.5L17.4 8.3Z"/>' +
  '<path class="sg-sun-rays-inner" stroke-width="0.95" stroke-linejoin="round" d="M20 5.5L22.2 10L26.8 7.8L26.2 12.6L31.4 13.3L28.8 17.5L33.5 20L28.8 22.5L31.4 26.7L26.2 27.4L26.8 32.2L22.2 30L20 34.5L17.8 30L13.2 32.2L13.8 27.4L8.6 26.7L11.2 22.5L6.5 20L11.2 17.5L8.6 13.3L13.8 12.6L13.2 7.8L17.8 10Z"/>' +
  '<circle class="sg-sun-face" cx="20" cy="20" r="9.4" stroke-width="1.35"/>' +
  '<circle class="sg-sun-cheek" cx="15" cy="21.5" r="1.45" opacity="0.65"/>' +
  '<circle class="sg-sun-cheek" cx="25" cy="21.5" r="1.45" opacity="0.65"/>' +
  '<path class="sg-sun-detail" d="M15.4 18.8C16.2 17.6 17.5 17.6 18.2 18.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path class="sg-sun-detail" d="M21.8 18.8C22.5 17.6 23.8 17.6 24.6 18.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path class="sg-sun-detail" d="M17.2 22.8C18.5 24.2 21.5 24.2 22.8 22.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '</svg>';

export const PAUSE_PLAY_ICON_SVG =
  '<span class="sg-icon-pause"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg></span>' +
  '<span class="sg-icon-play"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.2 2.6L13 8L4.2 13.4Z"/></svg></span>';

export const SOUND_MUTE_ICON_SVG =
  '<span class="sg-icon-sound-on"><svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path fill="currentColor" d="M2.2 5.6H5.2L8.9 2.6V13.4L5.2 10.4H2.2C1.7 10.4 1.4 10.1 1.4 9.6V6.4C1.4 5.9 1.7 5.6 2.2 5.6Z"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M11 5.4C12 6.2 12.5 7.1 12.5 8C12.5 8.9 12 9.8 11 10.6"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M13 3.7C14.3 4.8 15 6.3 15 8C15 9.7 14.3 11.2 13 12.3"/>' +
  '</svg></span>' +
  '<span class="sg-icon-sound-off"><svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path fill="currentColor" d="M2.2 5.6H5.2L8.9 2.6V13.4L5.2 10.4H2.2C1.7 10.4 1.4 10.1 1.4 9.6V6.4C1.4 5.9 1.7 5.6 2.2 5.6Z"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" d="M11 5.5L14.8 10.5M14.8 5.5L11 10.5"/>' +
  '</svg></span>';
