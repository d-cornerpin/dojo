// A job is sketched in the glass. Background work stays in the status line.
export function OrbMarks() {
  return (
    <svg className="orb-marks" aria-hidden="true" viewBox="0 0 100 100" fill="none"
      stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round">
      <g className="orb-feeling" strokeWidth="1.2">
        <path data-feeling="startled" d="M50 10V24M21 19L31 30M79 19L69 30M15 49L26 51M85 49L74 51" />
        <path data-feeling="joyous" d="M48 22Q50 46 73 48Q50 50 48 76Q46 50 22 48Q46 46 48 22ZM73 13V33M63 23H83M26 66V80M19 73H33" />
        <path data-feeling="excited" d="M55 12L31 55H48L43 87L71 42H53Z" />
        <path data-feeling="success" d="M22 49L43 69L79 30" strokeWidth="3" />
        <path data-feeling="working" d="M33 26L53 50L33 74M54 26L74 50L54 74" />
        <path data-feeling="calm" d="M14 50Q31 41 50 50T86 50M20 61Q33 54 50 61T80 61M33 72Q41 69 50 72T67 72" />
        <path data-feeling="confused" d="M33 35C33 12 69 13 66 35C65 48 49 46 49 62M49 75V77" />
        <path data-feeling="curious" d="M18 39Q50 4 82 39Q50 74 18 39ZM69 37A10 10 0 1 1 49 37A10 10 0 1 1 69 37" />
        <path data-feeling="sheepish" d="M71 23Q74 76 30 68Q20 29 71 23ZM21 80Q32 60 54 45" />
        <path data-feeling="waiting" d="M31 21H69M31 79H69M35 21C35 47 65 53 65 79M65 21C65 47 35 53 35 79M42 69L50 62L58 69" />
        <path data-feeling="mad" d="M14 54L34 34L42 56L59 28L65 51L86 38M32 74L47 62L52 77L70 61" />
        <path data-feeling="sympathetic" d="M50 76C39 65 18 53 18 37C18 20 39 16 50 32C61 16 82 20 82 37C82 53 61 65 50 76Z" />
      </g>
      <g data-mark="image">
        <path pathLength="1" d="M13 62L27 46L35 54L50 36L68 58L75 51L88 63H13Z" />
        <path pathLength="1" d="M39 49L45 47L50 51L54 45L60 49M56 43A9 9 0 1 1 68 50" />
        <path pathLength="1" d="M21 68H82 M36 73H69 M42 78H60" />
        <path pathLength="1" d="M21 40q4-2 8 2q4-5 8-3M73 23v12M67 29h12" />
      </g>
      <path data-mark="audio" d="M9 50H24Q27 26 31 50T38 50Q43 1 47 50T56 50Q61 18 65 50T72 50H91" />
      <path data-mark="song" d="M15 38H85M15 48H85M15 58H85M42 65V30L69 23V58
        M42 65A8 6 0 1 1 26 65A8 6 0 1 1 42 65M69 58A8 6 0 1 1 53 58A8 6 0 1 1 69 58" />
      <path data-mark="video" d="M18 28H82V72H18ZM44 39L61 50L44 61ZM26 28V72M74 28V72" />
      <g data-mark="project">
        <circle cx="50" cy="50" r="29" opacity=".35" />
        <circle className="orb-fraction" cx="50" cy="50" r="29" pathLength="1" transform="rotate(-90 50 50)" strokeWidth="3" />
        <path d="M39 64V35Q45 30 51 35T63 35V51Q57 56 51 51T39 51" />
      </g>
      <path data-mark="compaction" d="M16 29H32C52 29 44 50 60 50H84M16 50H60M16 71H32C52 71 44 50 60 50" />
      <path data-mark="muted" strokeWidth="4" d="M38 29A12 12 0 0 1 62 32V46M38 43V50Q38 63 52 62
        M27 48A23 23 0 0 0 61 68M73 48Q73 54 70 58M50 72V80M39 80H61M20 20L80 80" />
      <path data-mark="check" strokeWidth="5" d="M24 50L42 68L77 31" />
      <path data-mark="alert" strokeWidth="5" d="M50 26V56M50 70V71" />
      <path data-mark="dreamer" strokeWidth="4.5" d="M69 68A34 34 0 0 1 36 16A35 35 0 1 0 82 65Z" />
      <path data-mark="healer" strokeWidth="4.5" d="M7 51H30L42 18L57 82L69 51H93" />
    </svg>
  );
}
