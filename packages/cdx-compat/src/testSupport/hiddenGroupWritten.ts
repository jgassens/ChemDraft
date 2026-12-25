/**
 * What commit eeef1181c, before the hidden atoms followed the drawing, wrote for the closed groups of an untouched drawing, the same in
 * CDXML and CDX, in the form of hiddenText. BondOrdering names each drawn bond by the Isotope of its other atom,
 * and a "to" line shows that atom.
 */
export const written = {
  "an amide": `
group p="150 130" NodeType="Fragment" BondOrdering="30 33"
  to 30 p="104 145"
  to 33 p="156 115"
  fragment ConnectionOrder="n3 n4"
    n0 Isotope="36" p="95 115"
    n1 Element="8" Isotope="37" p="115 156"
    n2 Element="7" Isotope="38" NumHydrogens="1" p="200 140"
    b0 B="n0" E="n1" Order="2"
    b1 B="n0" E="n2"
    n3 NodeType="ExternalConnectionPoint" p="115 104"
    b2 B="n0" E="n3"
    n4 NodeType="ExternalConnectionPoint" p="175 156"
    b3 B="n2" E="n4"`,
  "an amide whose label alone has a depth": `
group p="150 130" xyz="150 130 4" NodeType="Fragment" BondOrdering="30 33"
  to 30 p="104 145"
  to 33 p="156 115"
  fragment ConnectionOrder="n3 n4"
    n0 Isotope="36" p="95 115"
    n1 Element="8" Isotope="37" p="115 156"
    n2 Element="7" Isotope="38" NumHydrogens="1" p="200 140"
    b0 B="n0" E="n1" Order="2"
    b1 B="n0" E="n2"
    n3 NodeType="ExternalConnectionPoint" p="115 104"
    b2 B="n0" E="n3"
    n4 NodeType="ExternalConnectionPoint" p="175 156"
    b3 B="n2" E="n4"`,
  "hidden centers": `
group p="140 130" NodeType="Fragment" BondOrdering="30 36"
  to 30 Element="9" p="60 100"
  to 36 Element="17" p="220 160"
  fragment ConnectionOrder="n5 n6"
    n0 Isotope="31" p="110 130"
    n1 Element="9" Isotope="32" p="110 160"
    n2 Isotope="33" p="140 130"
    n3 Element="9" Isotope="34" p="140 100"
    n4 Isotope="35" p="170 150"
    b0 B="n0" Display="WedgeBegin" E="n1"
    b1 B="n0" E="n2"
    b2 B="n2" Display="WedgedHashBegin" E="n3"
    b3 B="n2" E="n4"
    n5 NodeType="ExternalConnectionPoint" p="60 100"
    b4 B="n5" E="n0"
    n6 NodeType="ExternalConnectionPoint" p="220 160"
    b5 B="n6" E="n4"`,
  "a hidden double bond": `
group p="140 130" NodeType="Fragment" BondOrdering="30 36"
  to 30 Element="9" p="60 100"
  to 36 Element="17" p="220 160"
  fragment ConnectionOrder="n2 n3"
    n0 Isotope="31" p="110 130"
    n1 Isotope="33" p="170 130"
    b0 B="n0" E="n1" Order="2"
    n2 NodeType="ExternalConnectionPoint" p="60 100"
    b1 B="n0" E="n2"
    n3 NodeType="ExternalConnectionPoint" p="220 160"
    b2 B="n1" E="n3"`,
  "one hidden atom with three ends": `
group p="140 130" NodeType="Fragment" BondOrdering="30 31 32"
  to 30 Element="9" p="100 100"
  to 31 Element="17" p="180 100"
  to 32 Element="35" p="140 180"
  fragment
    n0 Isotope="33" p="140 130"
    n1 NodeType="ExternalConnectionPoint" p="100 100"
    b0 B="n1" Display="WedgeEnd" E="n0"
    n2 NodeType="ExternalConnectionPoint" p="180 100"
    b1 B="n2" E="n0"
    n3 NodeType="ExternalConnectionPoint" p="140 180"
    b2 B="n3" E="n0"`,
  "a charged group": `
group p="130 140" NodeType="Nickname" BondOrdering="30"
  to 30 p="100 140"
  fragment
    n0 Charge="1" Element="7" Isotope="33" p="130 140"
    n1 Isotope="34" p="150 120"
    n2 Isotope="35" p="150 160"
    n3 Isotope="36" p="110 160"
    b0 B="n0" E="n1"
    b1 B="n0" E="n2"
    b2 B="n0" E="n3"
    n4 NodeType="ExternalConnectionPoint" p="100 140"
    b3 B="n4" E="n0"`,
  "two groups": `
group p="130 130" NodeType="Fragment" BondOrdering="30 group1"
  to 30 p="70 120"
  to group1 p="190 130"
  fragment
    n0 Isotope="36" p="130 130"
    n1 Element="8" Isotope="37" p="130 100"
    b0 B="n0" E="n1" Order="2"
    n2 NodeType="ExternalConnectionPoint" p="70 120"
    b1 B="n2" E="n0"
    n3 NodeType="ExternalConnectionPoint" p="190 130"
    b2 B="n3" E="n0"
group p="190 130" NodeType="Fragment" BondOrdering="group0 33"
  to group0 p="130 130"
  to 33 p="250 120"
  fragment
    n0 Element="7" Isotope="38" NumHydrogens="1" p="190 130"
    n1 NodeType="ExternalConnectionPoint" p="130 130"
    b0 B="n1" E="n0"
    n2 NodeType="ExternalConnectionPoint" p="250 120"
    b1 B="n2" E="n0"`,
  "a drawn center": `
group p="190 150" NodeType="Fragment" BondOrdering="30 33"
  to 30 p="150 150"
  to 33 Element="17" p="215 185"
  fragment ConnectionOrder="n2 n3"
    n0 Isotope="34" p="175 150"
    n1 Isotope="35" p="205 170"
    b0 B="n0" E="n1"
    n2 NodeType="ExternalConnectionPoint" p="150 150"
    b1 B="n2" E="n0"
    n3 NodeType="ExternalConnectionPoint" p="215 185"
    b2 B="n3" E="n1"`,
  "a group without a bond": `
group p="140 130" NodeType="Nickname"
  fragment
    n0 Charge="1" Element="7" Isotope="33" p="140 130"
    n1 Isotope="34" p="110 110"
    n2 Isotope="35" p="170 110"
    n3 Isotope="36" p="140 160"
    b0 B="n0" E="n1"
    b1 B="n0" Display="WedgeBegin" E="n2"
    b2 B="n0" E="n3"`
};
