import { memo } from "react";

/** Two inks and the colour of the page. The clock only redraws on the minute. */
export const LondonSkyline = memo(function LondonSkyline({ time }: { time: string }) {
  const hours = Number(time.slice(0, 2));
  const minutes = Number(time.slice(3));
  return (
    <div className="london-backdrop" aria-hidden="true">
      <svg className="london-skyline" viewBox="0 0 640 288" preserveAspectRatio="xMaxYMax meet"
        fill="var(--print)" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="screen" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(25)">
            <circle cx="1.5" cy="1.5" r="0.65" />
          </pattern>
          <pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(34)">
            <path d="M0 0V4" stroke="var(--etch)" strokeWidth="1.5" />
          </pattern>
          <pattern id="gothic" width="12" height="38" patternUnits="userSpaceOnUse">
            <path fill="var(--etch)" d="M1 37V1h1v36Zm3-5V10l3-5 3 5v22Zm0 2h6v2H4Z" />
            <path d="M6 31V13l1-3 1 3v18Zm-2-13h6v1H4Z" />
          </pattern>
          <g id="pinnacle">
            <path d="M0 0v-15h1v-9h1l1-7 1 7h1v9h1V0Z" />
            <path stroke="var(--etch)" strokeWidth="0.8" d="M1.5 0v-14M0-11h6M0-14h6" />
          </g>
          <g id="bay">
            <path d="M0 0v-57l4-3v-8h4v7h10v-7h4v8l4 3V0Z" />
            <use href="#pinnacle" x="1" y="-49" />
            <use href="#pinnacle" x="19" y="-49" />
            <path fill="var(--etch)" d="M2-54h22v1H2Zm0 8h22v1H2Zm0 40h22v1H2Z" />
            <path fill="url(#gothic)" d="M0-44h26v36H0Z" />
            <path stroke="var(--etch)" strokeWidth="0.8" d="M1-53v50m23-50v50M5-48v-3m4 3v-3m4 3v-3m4 3v-3m4 3v-3" />
          </g>
          <g id="lamp">
            <path stroke="var(--print)" strokeWidth="1.5" fill="none" d="M0 0v-23m0 12-5-6v-3m5 9 5-6v-3" />
            <path d="M-2 0v-5l2-5 2 5v5ZM0-29l3 4-2 5h-2l-2-5Zm-5 4 2 3-1 4h-2l-1-4Zm10 0 2 3-1 4H4l-1-4Z" />
            <path stroke="var(--etch)" strokeWidth="1.4" d="M0-25v3m-5 0v2m10-2v2" />
          </g>
        </defs>

        {/* Screen-printed sun and fine breaks of cloud. */}
        <circle cx="416" cy="144" r="102" fill="var(--sun)" />
        <circle cx="416" cy="144" r="102" fill="url(#screen)" opacity=".28" />
        <path fill="var(--bg)" d="M240 95h101l-24 2h-76zm147 31h178v2H412zm72-25h80v1h-95zm-189 42h133l-6 2H280zm79 13h205v2H338zm-42 9h111v3H295zm129 10h113v4H433Z" />
        <g stroke="var(--ink)" fill="none" strokeLinecap="round">
          <path opacity=".28" d="M148 94h156m-98 5h85m194 1h97m-83-4h46m-350 38h88m-174 7h114m296-5h104m-74 4h95" />
          <path strokeWidth="1.7" d="M262 65q7-1 11 4 2-6 10-8m-32 15q5 0 8 3 2-4 7-5m27-19q4 0 7 3 1-4 6-5M550 67q6 0 10 4 2-5 8-6m4-10q4-1 7 3 2-4 6-4" />
        </g>
        <path fill="var(--ink)" opacity=".16" d="M0 206h38v-11h39v-9h37v11h31v-19h30v20h80v-24h31v6h31v-21h17v24h41v-19h25v18h54v-11h20v-13h12v31h14v-15h25v-10h20v20h11v-27h14v-12h5v12h6v-12h4v12h15v21h20v-14h33v69H0Z" />

        {/* Far bank, the palace roofline and the two outer towers. */}
        <g stroke="var(--outline)" strokeWidth=".85" strokeLinejoin="round">
          <path d="M28 230v-32h55v-16h13v-23l5-12 5 12v24h12v-31h-2l6-15 6 15h-2v28h20v-13h27v-47h40v46h30v-5h8v5h12v-11h12v9h17v-11h6v-12l6-25 6 25v12h9v10h51v-13h7v13h28v-38h43v59h14v-28h6v-5l3-12 3 12v5h5v28h19v-8h33v53Z" />
        </g>
        <path d="M175 231V119h-2v-9h3V98h3v12h5v-8h3v8h12v-8h3v8h6V98h3v12h3v9h-2v112Z" />
        <path d="M175 128h37v95h-37Z" fill="url(#gothic)" />
        <path d="M193 111V77" stroke="var(--ink)" />
        <path d="M193 78q-8 5-16 1t-13 2l1 12q7-5 14-1t14-2Z" fill="var(--sun)" />
        <path stroke="var(--etch)" d="M174 118h39m-38 6h38m-34-12v112m28-112v112" />
        <path d="M70 228v-32h96v32Z" fill="url(#gothic)" />
        <g>
          {[138, 212, 238, 264, 290, 316, 342, 368, 457, 483].map(x =>
            <use key={x} href="#bay" x={x} y="229" />
          )}
        </g>
        <path d="M24 224h467v16H24Z" />
        <path d="M24 226h467m-460 4h397" stroke="var(--etch)" />
        <path d="M273 230v-57l7-11v-10h4v10l7 11v57m45 0v-57l7-11v-10h4v10l7 11v57" />
        <path d="M278 224v-49l4-7 4 7v49Zm63 0v-49l4-7 4 7v49Z" fill="url(#hatch)" />

        {/* Elizabeth Tower, including the minute track and live clock hands. */}
        <g transform="translate(426 0)">
          <path d="M-22 233V102h-3V92h3V81l5-9v-9l9-21v-8l6-11V12h4v11l6 11v8l9 21v9l5 9v11h3v10h-3v131Z" stroke="var(--outline)" />
          <path stroke="var(--etch)" fill="none" d="M-15 65h30m-31 6h32m-36 10h40m-42 6h44m-46 7h48m-45 7h42m-44 42h46m-45 4h44m-44 8h44m-45 3h46M-7 42H7m-14-6H7M0 41v24m-4-22-7 22m15-22 7 22" />
          <path fill="url(#hatch)" d="M1 43h4l10 21H1Zm0 30h14l4 7H1ZM-21 160h5v65h-5Z" />
          <use href="#pinnacle" x="-25" y="102" />
          <use href="#pinnacle" x="19" y="102" />
          <g stroke="var(--etch)" strokeWidth="1.4">
            {[-17, -11, -5, 1, 7, 13, 18].map(x => <path key={x} d={`M${x} 160v63m0-134v-6m0 69v-3`} />)}
          </g>
          <path stroke="var(--etch)" fill="none" strokeWidth="1.5" d="M-19 104h38v36h-38Zm3 58h32m-32 47h32" />
          <circle cy="122" r="17" fill="var(--etch)" />
          <circle cy="122" r="15.5" fill="var(--clock)" stroke="var(--print)" />
          <g transform="translate(0 122)" stroke="var(--print)" strokeWidth="1.45">
            {Array.from({ length: 12 }, (_, i) => <path key={i} d="M0-11v-3" transform={`rotate(${i * 30})`} />)}
            <circle r="9.5" fill="none" strokeWidth=".55" />
            <path d="M0 2V-8" strokeWidth="2.2" transform={`rotate(${30 * hours + minutes / 2})`} />
            <path d="M0 2v-14" transform={`rotate(${6 * minutes})`} />
            <circle r="1.5" />
          </g>
        </g>

        {/* The Thames, Westminster Bridge and a Routemaster. */}
        <path fill="var(--ink)" opacity=".14" d="M0 240h640v48H0Z" />
        <path fill="var(--sun)" d="M294 242h172l-16 3H306Zm26 7h155l-47 2H304Zm25 7h109l-25 2h-95Zm28 5h110l-32 3h-99zm-5 7h65l-14 2h-71zm15 7h60l-29 2h-41zm20 6h52l-15 1h-42Z" />
        <path stroke="var(--ink)" opacity=".5" fill="none" d="M65 245h170m-87 3h114m-184 6h127m76 0h87m-4-9h22m-119 13h54m-160 1h74m-185 6h114m11 4h164m-85 5h41m-88 4h32m110-6h60m35-8h12m-101 17h57m-143 4h34m301-24h67m-90 12h74m3-5h24m-94 13h141" />
        <g transform="translate(0 4) rotate(-6 520 207)">
          <path d="M149 214 640 193v45h-19c-5-29-94-27-98 5h-20c-5-27-80-26-88 3h-19c-3-24-65-23-72 1h-13c-3-20-59-18-64 2h-17c0-20-54-20-58 1h-23Z" stroke="var(--outline)" />
          <path fill="none" stroke="var(--etch)" strokeWidth="1.15" d="m148 217 492-21m-492 25 492-21m-452 22 452-18M311 234c-13-19-50-18-65 1m151-2c-10-25-63-24-75 0m182-2c-12-29-78-28-91 0m208-4c-12-32-90-31-101 2" />
          <path d="M309 213h12v33h-12zm85-4h15v36h-15zm110-5h17v38h-17zm119-6h17v40h-17Z" />
          <path fill="url(#hatch)" d="M307 218h12v29h-12zm84-3h17v31h-17zm110-6h18v34h-18zm119-6h20v36h-20Z" />
          <use href="#lamp" x="317" y="207" />
          <use href="#lamp" x="403" y="204" />
          <use href="#lamp" x="513" y="199" />
          <use href="#lamp" x="632" y="194" />
          <g transform="translate(539 167) rotate(-2)">
            <rect width="62" height="30" rx="4" fill="var(--sun)" />
            <path d="M3 4h48v8H3zm51 0h5v8h-5ZM3 17h48v7H3zm51 0h5v11h-5Z" />
            <path stroke="var(--sun)" strokeWidth="1.5" d="M14 3v23M26 3v23M38 3v23" />
            <path stroke="#ffe7c4" strokeWidth=".9" d="M1 14h60" />
            <circle cx="13" cy="30" r="4" /><circle cx="49" cy="30" r="4" />
          </g>
        </g>
      </svg>
    </div>
  );
});
