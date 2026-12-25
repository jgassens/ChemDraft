/** Drawings written for the tests of where a closed group's hidden atoms are written. */
// Every drawing here was written for these tests. Every atom has its own Isotope number, so a test can name one.
export const font = 'font="3" size="10" face="96"';
export const page = (body: string) => `<CDXML BondLength="30"><page id="1"><fragment id="2">${body}</fragment></page></CDXML>`;
export const point = (id: number, at: string, to: string) => `<n id="${id}" p="${at}" NodeType="ExternalConnectionPoint"/><b id="${id + 1}" B="${id}" E="${to}"/>`;
/** F-CH(CH3)-CONH-CH(CH3)-Cl: a wedge on each side, the hidden C and N each at an end. Isotopes 30 and 33 are the centers beside the group. */
export const amide = page([
  '<n id="3" p="104 145" Isotope="30"/><n id="4" p="156 115" Isotope="33"/><n id="5" p="78 130" Element="9" Isotope="31"/>',
  '<n id="6" p="104 175" Isotope="32"/><n id="7" p="182 130" Element="17" Isotope="34"/><n id="8" p="156 145" Isotope="35"/>',
  `<n id="10" p="150 130" NodeType="Fragment" BondOrdering="60 61"><t p="146 133.6"><s ${font}>CONH</s></t><fragment id="12" ConnectionOrder="26 28">`,
  '<n id="21" p="95 115" Isotope="36"/><n id="22" p="115 156" Element="8" Isotope="37"/><n id="23" p="200 140" Element="7" NumHydrogens="1" Isotope="38"/>',
  '<b id="30" B="21" E="22" Order="2"/><b id="31" B="21" E="23"/><n id="26" p="115 104" NodeType="ExternalConnectionPoint"/><b id="27" B="21" E="26"/>',
  '<n id="28" p="175 156" NodeType="ExternalConnectionPoint"/><b id="29" B="23" E="28"/></fragment></n>',
  '<b id="60" B="3" E="10"/><b id="61" B="10" E="4"/><b id="62" B="3" E="5"/><b id="63" B="3" E="6" Display="WedgeBegin"/><b id="64" B="4" E="7"/><b id="65" B="4" E="8" Display="WedgeBegin"/>'
].join(""));
/** X-[A(F)-B(F)-C]-Y: A (31, at the end) and B (33, deeper) are hidden centers, one with a wedge and one with a hash, or with depth. */
export const inside = (deep: boolean, mark = (display: string) => ` Display="${display}"`) => {
  const places: Record<number, string> = { 30: "60 100", 36: "220 160", 31: "110 130", 32: "110 160", 33: "140 130", 34: "140 100", 35: "170 150" };
  const at = (iso: number) => `p="${places[iso]}"${deep ? ` xyz="${places[iso]} ${(iso * 7) % 11 - 5}"` : ""}`;
  return page(`<n id="3" ${at(30)} Element="9" Isotope="30"/><n id="4" ${at(36)} Element="17" Isotope="36"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" ${at(31)} Isotope="31"/><n id="22" ${at(32)} Element="9" Isotope="32"/><n id="23" ${at(33)} Isotope="33"/>
   <n id="24" ${at(34)} Element="9" Isotope="34"/><n id="25" ${at(35)} Isotope="35"/>
   <b id="30" B="21" E="22"${deep ? "" : mark("WedgeBegin")}/><b id="31" B="21" E="23"/><b id="32" B="23" E="24"${deep ? "" : mark("WedgedHashBegin")}/><b id="33" B="23" E="25"/>
   ${point(26, places[30]!, "21")}${point(28, places[36]!, "25")}</fragment></n><b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
};
/** X-[P=Q]-Y: the hidden double bond is cis or trans by where X and Y stand. */
export const alkene = page(`<n id="3" p="60 100" Element="9" Isotope="30"/><n id="4" p="220 160" Element="17" Isotope="36"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" p="110 130" Isotope="31"/><n id="23" p="170 130" Isotope="33"/><b id="30" B="21" E="23" Order="2"/>
   <n id="26" p="60 100" NodeType="ExternalConnectionPoint"/><b id="27" B="21" E="26"/><n id="28" p="220 160" NodeType="ExternalConnectionPoint"/><b id="29" B="23" E="28"/></fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
/** One group with three bonds, whose one hidden atom is a center (a wedge on one bond), and NMe3+ with one bond beside a center. */
export const hub = page(`<n id="3" p="100 100" Element="9" Isotope="30"/><n id="4" p="180 100" Element="17" Isotope="31"/><n id="5" p="140 180" Element="35" Isotope="32"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61 62"><t p="136 133.6"><s ${font}>X3</s></t><fragment id="12">
   <n id="21" p="140 130" Isotope="33"/>${point(26, "100 100", "21")}${point(28, "180 100", "21")}${point(30, "140 180", "21")}</fragment></n>
  <b id="60" B="10" E="3"/><b id="61" B="10" E="4"/><b id="62" B="10" E="5"/>`.replace('id="27" B="26" E="21"', 'id="27" B="26" E="21" Display="WedgeEnd"'));
export const charged = page(`<n id="3" p="100 140" Isotope="30"/><n id="4" p="70 110" Element="17" Isotope="31"/><n id="5" p="100 170" Isotope="32"/><b id="62" B="3" E="4"/><b id="63" B="3" E="5" Display="WedgeBegin"/>
  <n id="10" p="130 140" NodeType="Nickname" Charge="1" BondOrdering="60"><t p="126 143.6"><s ${font}>NMe3+</s></t><fragment id="12"><n id="21" p="130 140" Element="7" Charge="1" Isotope="33"/>
   <n id="22" p="150 120" Isotope="34"/><n id="23" p="150 160" Isotope="35"/><n id="24" p="110 160" Isotope="36"/><b id="31" B="21" E="22"/><b id="32" B="21" E="23"/><b id="33" B="21" E="24"/>${point(26, "100 140", "21")}</fragment></n>
  <b id="60" B="3" E="10"/>`);
/** Two closed groups bonded to each other, with a center drawn beside each. */
export const pair = page(`<n id="3" p="70 120" Isotope="30"/><n id="4" p="250 120" Isotope="33"/><n id="5" p="50 150" Element="9" Isotope="31"/><n id="6" p="70 90" Isotope="32"/>
  <n id="7" p="270 150" Element="17" Isotope="34"/><n id="8" p="250 90" Isotope="35"/>
  <n id="10" p="130 130" NodeType="Fragment" BondOrdering="60 61"><t p="126 133.6"><s ${font}>CO</s></t><fragment id="12"><n id="21" p="130 130" Isotope="36"/><n id="22" p="130 100" Element="8" Isotope="37"/><b id="30" B="21" E="22" Order="2"/>${point(26, "70 120", "21")}${point(28, "190 130", "21")}</fragment></n>
  <n id="11" p="190 130" NodeType="Fragment" BondOrdering="61 62"><t p="186 133.6"><s ${font}>NH</s></t><fragment id="13"><n id="41" p="190 130" Element="7" NumHydrogens="1" Isotope="38"/>${point(46, "130 130", "41")}${point(48, "250 120", "41")}</fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="11"/><b id="62" B="11" E="4"/><b id="63" B="3" E="5"/><b id="64" B="3" E="6" Display="WedgeBegin"/><b id="65" B="4" E="7"/><b id="66" B="4" E="8" Display="WedgeBegin"/>`);
/** X-[A(F)-B(Cl)]-Y: A (31) and B (33) are hidden centers that share a bond, and each of them meets an end. */
export const adjacent = (deep: boolean) => {
  const places: Record<number, string> = { 30: "60 100", 36: "220 160", 31: "110 130", 32: "110 160", 33: "140 130", 34: "140 100" };
  const at = (iso: number) => `p="${places[iso]}"${deep ? ` xyz="${places[iso]} ${(iso * 7) % 11 - 5}"` : ""}`;
  return page(`<n id="3" ${at(30)} Element="9" Isotope="30"/><n id="4" ${at(36)} Element="17" Isotope="36"/>
  <n id="10" p="125 130" NodeType="Fragment" BondOrdering="60 61"><t p="121 133.6"><s ${font}>AB</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" ${at(31)} Isotope="31"/><n id="22" ${at(32)} Element="9" Isotope="32"/><n id="23" ${at(33)} Isotope="33"/>
   <n id="24" ${at(34)} Element="17" Isotope="34"/><b id="30" B="21" E="23"/><b id="31" B="21" E="22"/><b id="32" B="23" E="24"/>
   ${point(26, places[30]!, "21")}${point(28, places[36]!, "23")}</fragment></n><b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
};
/** A depth for every node of a drawing that has none: the z of an atom is its id modulo 7, less 3, so no two neighbors share one. */
export const withDepth = (source: string) =>
  source.replace(/<n id="(\d+)" p="([\d.]+ [\d.]+)"/g, (_whole, id: string, at: string) => `<n id="${id}" p="${at}" xyz="${at} ${Number(id) % 7 - 3}"`);
/** The same drawing with an xyz on the group node alone, which a reader ignores. */
export const withNodeDepth = (source: string) => source.replace(/<n id="10" p="(\d+ \d+)"/, '<n id="10" p="$1" xyz="$1 4"');
/**
 * X-[A-B]-Y: a drawn center (Isotope 30) sits beside the group, and its bond to the group has another bond (to the F, 31) almost opposite it;
 * the bond to the C (32) is a wedge. A and B each meet an end, and Y (33) is the group's other neighbor.
 */
export const beyond = page(`<n id="3" p="150 150" Isotope="30"/><n id="4" p="215 185" Element="17" Isotope="33"/><n id="5" p="110 150.6" Element="9" Isotope="31"/><n id="6" p="150 120" Isotope="32"/>
  <n id="10" p="190 150" NodeType="Fragment" BondOrdering="60 61"><t p="186 153.6"><s ${font}>AB</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" p="175 150" Isotope="34"/><n id="23" p="205 170" Isotope="35"/><b id="30" B="21" E="23"/>${point(26, "150 150", "21")}${point(28, "215 185", "23")}</fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="4"/><b id="62" B="3" E="5"/><b id="63" B="3" E="6" Display="WedgeBegin"/>`);
/** A charged group on its own, with a hidden center (33) that has a wedge: no bond joins its hidden atoms to the page. */
export const lone = page(`<n id="10" p="140 130" NodeType="Nickname" Charge="1"><t p="136 133.6"><s ${font}>NMe3+</s></t><fragment id="12">
  <n id="21" p="140 130" Element="7" Charge="1" Isotope="33"/><n id="22" p="110 110" Isotope="34"/><n id="23" p="170 110" Isotope="35"/><n id="24" p="140 160" Isotope="36"/>
  <b id="31" B="21" E="22"/><b id="32" B="21" E="23" Display="WedgeBegin"/><b id="33" B="21" E="24"/></fragment></n>`);
/** CH3-[C6H4]-Cl: a closed benzene ring, joined at two opposite atoms (31 and 34). */
export const phenylene = page(`<n id="3" p="90 130" Isotope="40"/><n id="4" p="210 130" Element="17" Isotope="41"/>
  <n id="10" p="150 130" NodeType="Fragment" BondOrdering="60 61"><t p="146 133.6"><s ${font}>C6H4</s></t><fragment id="12">
   <n id="21" p="120 130" Isotope="31"/><n id="22" p="135 104" Isotope="32"/><n id="23" p="165 104" Isotope="33"/>
   <n id="24" p="180 130" Isotope="34"/><n id="25" p="165 156" Isotope="35"/><n id="26" p="135 156" Isotope="36"/>
   <b id="30" B="21" E="22" Order="2"/><b id="31" B="22" E="23"/><b id="32" B="23" E="24" Order="2"/><b id="33" B="24" E="25"/>
   <b id="34" B="25" E="26" Order="2"/><b id="35" B="26" E="21"/>${point(36, "90 130", "21")}${point(38, "210 130", "24")}</fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
/** The same drawing with a phenyl ring in the place of an atom that has one bond: 50 is its atom beside the label. */
export const withPhenyl = (source: string, id: string, [x, y]: readonly [number, number]) => {
  const places = [[0, 0], [-15, -26], [-45, -26], [-60, 0], [-45, 26], [-15, 26]];
  const atoms = places.slice(1).map(([dx, dy], index) => `<n id="${81 + index}" p="${x + dx!} ${y + dy!}" Isotope="${51 + index}"/>`);
  const bonds = places.map((_, index) =>
    `<b id="${90 + index}" B="${index ? 80 + index : id}" E="${index < 5 ? 81 + index : id}"${index % 2 ? "" : ' Order="2"'}/>`);
  return source.replace(new RegExp(`<n id="${id}"[^>]*/>`), `<n id="${id}" p="${x} ${y}" Isotope="50"/>`)
    .replace("</fragment></page>", `${atoms.join("")}${bonds.join("")}</fragment></page>`);
};
/** A ring of `size` atoms, two of which (31 and 33) the label hides. Its double bond is the hidden one, or the one next to the label. */
export const ringThroughLabel = (size: number, doubleBond: "hidden" | "drawn") => {
  const radius = 15 / Math.sin(Math.PI / size);
  const places = Array.from({ length: size }, (_, index) => {
    const angle = (2 * index - 1) * Math.PI / size;
    return `${(200 + radius * Math.sin(angle)).toFixed(3)} ${(200 - radius * Math.cos(angle)).toFixed(3)}`;
  });
  const drawn = places.slice(2).map((at, index) => `<n id="${40 + index}" p="${at}" Isotope="${40 + index}"/>`);
  const bonds = drawn.slice(1).map((_, index) => `<b id="${70 + index}" B="${40 + index}" E="${41 + index}"${doubleBond === "drawn" && index === 0 ? ' Order="2"' : ""}/>`);
  return page(`${drawn.join("")}<n id="10" p="200 ${(200 - radius * Math.cos(Math.PI / size)).toFixed(3)}" NodeType="Fragment" BondOrdering="60 61"><t p="196 190"><s ${font}>AB</s></t>
    <fragment id="12"><n id="21" p="${places[0]}" Isotope="31"/><n id="23" p="${places[1]}" Isotope="33"/><b id="30" B="21" E="23"${doubleBond === "hidden" ? ' Order="2"' : ""}/>
    ${point(26, places[size - 1]!, "21")}${point(28, places[2]!, "23")}</fragment></n><b id="60" B="${40 + size - 3}" E="10"/><b id="61" B="10" E="40"/>${bonds.join("")}`);
};
/** F-[C2H2]-[CONH]-CH3: two groups bonded to each other, with a hidden double bond (31 and 33) in the first. The CONH comes first in the file. */
export const enamide = page(`<n id="11" p="200 130" NodeType="Fragment" BondOrdering="61 62"><t p="196 133.6"><s ${font}>CONH</s></t><fragment id="13">
   <n id="41" p="170 145" Isotope="35"/><n id="42" p="170 175" Element="8" Isotope="36"/><n id="43" p="200 130" Element="7" NumHydrogens="1" Isotope="37"/>
   <b id="50" B="41" E="42" Order="2"/><b id="51" B="41" E="43"/>${point(46, "140 130", "41")}${point(48, "230 130", "43")}</fragment></n>
  <n id="3" p="80 115" Element="9" Isotope="30"/><n id="4" p="230 130" Isotope="34"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>C2H2</s></t><fragment id="12">
   <n id="21" p="110 130" Isotope="31"/><n id="23" p="140 130" Isotope="33"/><b id="30" B="21" E="23" Order="2"/>
   ${point(26, "80 115", "21")}${point(28, "200 130", "23")}</fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="11"/><b id="62" B="11" E="4"/>`);
/** (X)(CH3)C=CH-CONH-CH3 with the double bond drawn (30 and 31) and X (32) on the side of the label. `carbon` is the place of the hidden C. */
export const acrylamide = (x: string, carbon: string) => page(`<n id="3" p="124 115" Isotope="30"/><n id="4" p="176 115" Isotope="34"/><n id="5" p="98 130" Isotope="31"/>
  <n id="6" p="98 160"${x} Isotope="32"/><n id="7" p="72 115" Isotope="33"/>
  <n id="10" p="150 130" NodeType="Fragment" BondOrdering="60 61"><t p="146 133.6"><s ${font}>CONH</s></t><fragment id="12">
   <n id="21" p="${carbon}" Isotope="36"/><n id="22" p="150 160" Element="8" Isotope="37"/><n id="23" p="160 125" Element="7" NumHydrogens="1" Isotope="38"/>
   <b id="30" B="21" E="22" Order="2"/><b id="31" B="21" E="23"/>${point(26, "124 115", "21")}${point(28, "176 115", "23")}</fragment></n>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="4"/><b id="62" B="3" E="5" Order="2"/><b id="63" B="5" E="6"/><b id="64" B="5" E="7"/>`);
/** F-[CH=CH]-Cl, an E double bond, with the label first in the file. Turned by -14.036 degrees about the label alone, F and Cl stand level with it. */
export const labelFirst = page(`<n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>C2H2</s></t><fragment id="12">
   <n id="21" p="110 135" Isotope="31"/><n id="23" p="170 135" Isotope="33"/><b id="30" B="21" E="23" Order="2"/>
   ${point(26, "80 115", "21")}${point(28, "188.9898 142.2474", "23")}</fragment></n>
  <n id="3" p="80 115" Element="9" Isotope="30"/><n id="4" p="188.9898 142.2474" Element="17" Isotope="36"/><b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
/** The acrylamide with a longer chain, whose end (43) is the eighth atom of the file. The far end of its drawn double bond (31) is the second. */
export const longAcrylamide = page(`<n id="3" p="124 115" Isotope="30"/><n id="5" p="98 130" Isotope="31"/><n id="4" p="176 115" Isotope="34"/>
  <n id="6" p="98 160" Isotope="32"/><n id="7" p="72 40" Isotope="33"/>
  <n id="10" p="150 130" NodeType="Fragment" BondOrdering="60 61"><t p="146 133.6"><s ${font}>CONH</s></t><fragment id="12">
   <n id="21" p="124 145" Isotope="36"/><n id="22" p="150 160" Element="8" Isotope="37"/><n id="23" p="160 125" Element="7" NumHydrogens="1" Isotope="38"/>
   <b id="30" B="21" E="22" Order="2"/><b id="31" B="21" E="23"/>${point(26, "124 115", "21")}${point(28, "176 115", "23")}</fragment></n>
  <n id="8" p="72 175" Isotope="42"/><n id="9" p="72 205" Isotope="43"/>
  <b id="60" B="3" E="10"/><b id="61" B="10" E="4"/><b id="62" B="3" E="5" Order="2"/><b id="63" B="5" E="6"/><b id="64" B="5" E="7"/><b id="65" B="6" E="8"/><b id="66" B="8" E="9"/>`);
/** X-[A=Q(Cl)-B]-Y, the double bond at a connecting atom: E/Z by the sides of X and of B. `more` is one more atom on Q. */
export const doubleAtEnd = (a: number, q: number, more = "") => page(`<n id="3" p="140 160" Element="9" Isotope="30"/><n id="4" p="115 115" Element="35" Isotope="36"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" p="140 130" Element="${a}" Isotope="31"/><n id="23" p="160 130" Element="${q}" Isotope="33"/><n id="24" p="180 150" Isotope="34"/>
   <n id="25" p="180 110" Element="17" Isotope="35"/><b id="30" B="21" E="23" Order="2"/><b id="31" B="23" E="24"/><b id="32" B="23" E="25"/>${more}
   ${point(26, "140 160", "21")}${point(28, "115 115", "24")}</fragment></n><b id="60" B="10" E="3"/><b id="61" B="10" E="4"/>`);
/** X-[A(B)=G]-Y: at the connecting atom A, a double bond to a group inside, which has `others` more bonds. */
export const doubleToGroup = (others: number) => {
  const more = ["180 150", "180 110", "185 130"].slice(0, others);
  const points = ["130 130", ...more].map((at, index) => point(74 + 2 * index, at, "71")).join("");
  return page(`<n id="3" p="100 160" Element="9" Isotope="30"/><n id="4" p="100 100" Element="17" Isotope="36"/>
    <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
     <n id="21" p="130 130" Isotope="31"/><n id="25" p="120 115" Isotope="35"/><b id="30" B="21" E="23" Order="2"/><b id="31" B="21" E="25"/>
     <n id="23" p="160 130" NodeType="Nickname"><t p="156 133"><s ${font}>Q</s></t><fragment id="70"><n id="71" p="160 130" Element="15" Isotope="33"/>${points}</fragment></n>
     ${more.map((at, index) => `<n id="${41 + index}" p="${at}" Element="9" Isotope="${41 + index}"/><b id="${50 + index}" B="23" E="${41 + index}"/>`).join("")}
     ${point(26, "100 160", "21")}${point(28, "100 100", "25")}</fragment></n><b id="60" B="10" E="3"/><b id="61" B="10" E="4"/>`);
};
/** X-[A(=S...)]-Y, both bonds of the label to the connecting atom A. `others` are the element and bond order of each further atom on S. */
export const toSulfur = (a: number, ...others: [element: number, order: 1 | 2][]) => page(`<n id="3" p="100 160" Element="9" Isotope="30"/>
  <n id="4" p="100 100" Element="17" Isotope="36"/><n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t>
  <fragment id="12" ConnectionOrder="26 28"><n id="21" p="130 130" Element="${a}" Isotope="31"/><n id="23" p="160 130" Element="16" Isotope="33"/><b id="30" B="21" E="23" Order="2"/>
   ${others.map(([element, order], index) => `<n id="${41 + index}" p="180 ${150 - 40 * index}" Element="${element}" Isotope="${41 + index}"/><b id="${50 + index}" B="23" E="${41 + index}" Order="${order}"/>`).join("")}
   ${point(26, "100 160", "21")}${point(28, "100 100", "21")}</fragment></n><b id="60" B="10" E="3"/><b id="61" B="10" E="4"/>`);
/** X-[C(B=Q-F)-C]-Y, the double bond between two atoms that meet no end. */
export const doubleDeeper = (b: number, q: number) => page(`<n id="3" p="60 100" Element="9" Isotope="30"/><n id="4" p="220 160" Element="17" Isotope="36"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
   <n id="21" p="110 130" Isotope="31"/><n id="22" p="125 150" Element="${b}" Isotope="32"/><n id="23" p="150 150" Element="${q}" Isotope="33"/>
   <n id="24" p="165 170" Element="9" Isotope="34"/><n id="25" p="160 120" Isotope="35"/>
   <b id="30" B="22" E="23" Order="2"/><b id="31" B="21" E="22"/><b id="32" B="23" E="24"/><b id="33" B="21" E="25"/>
   ${point(26, "60 100", "21")}${point(28, "220 160", "25")}</fragment></n><b id="60" B="3" E="10"/><b id="61" B="10" E="4"/>`);
/** A group with three ends, two at A (31) and one at B (33). ConnectionOrder is the element order of the points (26, 28, 40) rotated. */
export const rotatedEnds = page(`<n id="3" p="90 100" Element="9" Isotope="30"/><n id="4" p="190 100" Element="17" Isotope="36"/><n id="5" p="140 185" Element="35" Isotope="37"/>
  <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61 62"><t p="136 133.6"><s ${font}>X3</s></t><fragment id="12" ConnectionOrder="28 40 26">
   <n id="21" p="130 130" Isotope="31"/><n id="23" p="150 140" Element="7" Isotope="33"/><b id="30" B="21" E="23"/>
   ${point(26, "140 185", "21")}${point(28, "90 100", "21")}${point(40, "190 100", "23")}</fragment></n>
  <b id="60" B="10" E="3"/><b id="61" B="10" E="4"/><b id="62" B="10" E="5"/>`);
