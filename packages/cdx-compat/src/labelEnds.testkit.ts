// Hand-written CDXML files with one group inside a chain, for the tests of `labelEnds`.

/**
 * F on the group's first end and Cl on its second, drawn left to right. `inner` is the group's own atoms, `first` and
 * `second` the ids of those its two bonds meet.
 */
export const inChainGroupFile = (label: string, inner: string, first: string, second: string): string =>
  `<?xml version="1.0"?><CDXML BondLength="30" LabelFont="3" LabelSize="10"><fonttable><font id="3" charset="iso-8859-1" name="Arial"/></fonttable>
<page id="1" BoundingBox="0 0 540 720"><fragment id="2"><n id="3" p="150 215" Element="9"/>
<n id="10" p="176 200" NodeType="Fragment" BondOrdering="60 61"><t id="115" p="172.1 203.6" LabelJustification="Left"><s font="3" size="10" face="96">${label}</s></t>
<fragment id="116" ConnectionOrder="26 28">${inner}
<n id="26" p="150 215" NodeType="ExternalConnectionPoint" ExternalConnectionNum="1"/><b id="27" B="26" E="${first}"/>
<n id="28" p="202 215" NodeType="ExternalConnectionPoint" ExternalConnectionNum="2"/><b id="29" B="28" E="${second}"/></fragment></n>
<n id="4" p="202 215" Element="17"/><b id="60" B="3" E="10"/><b id="61" B="10" E="4"/></fragment></page></CDXML>`;

const carbonyl = '<n id="20" p="176 200"/><n id="21" p="176 170" Element="8"/><b id="22" B="20" E="21" Order="2"/>';
const second = (attributes: string) => `<n id="24" p="190 200" ${attributes}/><b id="25" B="20" E="24"/>`;
const ester = carbonyl + second('Element="8"');
/** C(=O)-NH: atoms 20 and 24. */
export const amideInner = carbonyl + second('Element="7" NumHydrogens="1"');
export const sulfonylInner = '<n id="20" p="176 200" Element="16"/><n id="21" p="168 170" Element="8"/><n id="23" p="184 170" Element="8"/><b id="22" B="20" E="21" Order="2"/><b id="30" B="20" E="23" Order="2"/>';

export const inChainGroupFiles: Readonly<Record<string, string>> = {
  CONH: inChainGroupFile("CONH", amideInner, "20", "24"),
  NHCO: inChainGroupFile("NHCO", amideInner, "24", "20"),
  COO: inChainGroupFile("COO", ester, "20", "24"),
  CO2: inChainGroupFile("CO2", ester, "20", "24"),
  OCO: inChainGroupFile("OCO", ester, "24", "20"),
  SO2NH: inChainGroupFile("SO2NH", sulfonylInner + second('Element="7" NumHydrogens="1"'), "20", "24"),
  CONMe: inChainGroupFile("CONMe", carbonyl + second('Element="7"') + '<n id="31" p="190 220"/><b id="32" B="24" E="31"/>', "20", "24"),
  // Written backward in the file itself, as its bonds are drawn.
  HNOC: inChainGroupFile("HNOC", amideInner, "24", "20"),
  OCHN: inChainGroupFile("OCHN", amideInner, "20", "24"),
  CH2CONH: inChainGroupFile("CH2CONH", `${amideInner}<n id="33" p="160 200"/><b id="34" B="33" E="20"/>`, "33", "24"),
  NHCOCH2NH: inChainGroupFile("NHCOCH2NH", `${carbonyl}${second('Element="7" NumHydrogens="1"')}<n id="33" p="160 200"/><b id="34" B="33" E="20"/>
<n id="35" p="150 200" Element="7" NumHydrogens="1"/><b id="36" B="33" E="35"/>`, "24", "35")
};
