// The Interactive 3D session: one Engine3dSession per 3D workspace, fed one protocol request line
// at a time. vendor/cmake compiles it with Emscripten into the WebAssembly module
// (avogadro3d.wasm) that each Interactive 3D worker runs; vendor/BUILD.md gives the recipe.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iomanip>
#include <iterator>
#include <limits>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include <emscripten/bind.h>

#include <Eigen/Core>
#include <Eigen/Dense>
#include <avogadro/calc/energyoptimizer.h>
#include <avogadro/calc/gradients.h>
#include <avogadro/calc/uff.h>
#include <avogadro/calc/uffdata.h>
#include <avogadro/core/constraint.h>
#include <avogadro/core/elements.h>
#include <avogadro/core/molecule.h>
#include <avogadro/core/vector.h>

namespace {

constexpr int kProtocolVersion = 3;

// The engine identity emitCommit and buildInfo report.
constexpr const char kEngineName[] = "avogadro3d-wasm";
constexpr const char kEngineVersion[] = "engine3d-module-1";

struct Coordinate {
  double x;
  double y;
  double z;
};

struct Bond {
  int from;
  int to;
  int order;
  // Written as aromatic (type 4), which the force field reads as single.
  bool aromatic = false;
};

struct MolfileGeometry {
  std::vector<std::string> elements;
  std::vector<Coordinate> coordinates;
  std::vector<Bond> bonds;
  std::vector<int> formalCharges;
  // Mass numbers, 0 where none is given. The force field does not read them; they tell ligands apart
  // (HeldStereo).
  std::vector<int> isotopes;
  // The first line that does not give what it should, or empty. The coordinates and bonds above then hold
  // a stand-in or lack one; a session that keeps its seed refuses that.
  std::string problem;
};

struct ForceFieldReport {
  bool avogadroBacked;
  bool ok;
  std::string name;
  std::string status;
  double energy;
  std::string warning;
};

ForceFieldReport notRunForceFieldReport() {
  return {
      false,
      false,
      "avogadro-placeholder",
      "not-run",
      std::numeric_limits<double>::quiet_NaN(),
      "Avogadro Core/Calc was not linked in this build."};
}

std::string jsonNumber(double value) {
  if (!std::isfinite(value)) {
    return "null";
  }
  std::ostringstream out;
  out << std::setprecision(10) << value;
  return out.str();
}

// Escapes a string for a JSON text: an id with a quote or a line break in it must not end the line.
std::string jsonEscape(const std::string& value) {
  std::string escaped;
  escaped.reserve(value.size());
  for (const char ch : value) {
    if (static_cast<unsigned char>(ch) < 0x20) {
      constexpr const char kHex[] = "0123456789abcdef";
      escaped += "\\u00";
      escaped.push_back(kHex[(ch >> 4) & 0xf]);
      escaped.push_back(kHex[ch & 0xf]);
      continue;
    }
    if (ch == '"' || ch == '\\') {
      escaped.push_back('\\');
    }
    escaped.push_back(ch);
  }
  return escaped;
}

std::string forceFieldJson(const ForceFieldReport& report) {
  std::ostringstream out;
  out << "{\"name\":\"" << jsonEscape(report.name)
      << "\",\"status\":\"" << jsonEscape(report.status) << "\"";
  if (std::isfinite(report.energy)) {
    out << ",\"energy\":" << jsonNumber(report.energy)
        << ",\"energyUnits\":\"kJ/mol\"";
  }
  out << ",\"avogadroBacked\":" << (report.avogadroBacked ? "true" : "false");
  if (!report.warning.empty()) {
    out << ",\"warning\":\"" << jsonEscape(report.warning) << "\"";
  }
  out << "}";
  return out.str();
}

std::string warningsJson(const ForceFieldReport& report) {
  if (report.warning.empty()) {
    return "[]";
  }
  return "[\"" + jsonEscape(report.warning) + "\"]";
}

// One value of a request. An object keeps every member in the order given, so that a repeated key can be
// told from a single one.
struct JsonValue {
  enum class Kind { Missing, Null, Boolean, Number, String, Array, Object };

  Kind kind = Kind::Missing;
  bool truth = false;
  double number = std::numeric_limits<double>::quiet_NaN();
  std::string text;
  std::vector<std::string> keys;  // an object's, one for each of its items
  std::vector<JsonValue> items;

  bool is(Kind other) const {
    return kind == other;
  }

  // The member of that name (the last, as JSON.parse reads a repeated one), or a missing value.
  const JsonValue& operator[](const std::string& key) const {
    static const JsonValue missing;
    for (std::size_t index = keys.size(); index-- > 0;) {
      if (keys[index] == key) {
        return items[index];
      }
    }
    return missing;
  }
};

// Reads a request line as JSON.parse does. Each key is then looked up in the object it belongs to, so no
// atom id or request id can pass for one.
class JsonReader {
public:
  explicit JsonReader(const std::string& text) : text_(text) {}

  // False when the text is not one JSON value.
  bool read(JsonValue& value) {
    return readValue(value, 0) && (skipSpace(), at_ == text_.size());
  }

private:
  static constexpr int kMaxDepth = 32;

  void skipSpace() {
    while (at_ < text_.size() &&
           (text_[at_] == ' ' || text_[at_] == '\t' || text_[at_] == '\n' || text_[at_] == '\r')) {
      ++at_;
    }
  }

  bool take(char wanted) {
    skipSpace();
    if (at_ >= text_.size() || text_[at_] != wanted) {
      return false;
    }
    ++at_;
    return true;
  }

  bool takeWord(const char* word) {
    const std::string wanted(word);
    if (text_.compare(at_, wanted.size(), wanted) != 0) {
      return false;
    }
    at_ += wanted.size();
    return true;
  }

  bool readValue(JsonValue& value, int depth) {
    skipSpace();
    if (at_ >= text_.size() || depth > kMaxDepth) {
      return false;
    }
    switch (text_[at_]) {
      case '{':
      case '[':
        return readItems(value, depth);
      case '"':
        value.kind = JsonValue::Kind::String;
        return readString(value.text);
      case 't':
        value.kind = JsonValue::Kind::Boolean;
        value.truth = true;
        return takeWord("true");
      case 'f':
        value.kind = JsonValue::Kind::Boolean;
        return takeWord("false");
      case 'n':
        value.kind = JsonValue::Kind::Null;
        return takeWord("null");
      default:
        value.kind = JsonValue::Kind::Number;
        return readNumber(value.number);
    }
  }

  bool readItems(JsonValue& value, int depth) {
    const bool object = text_[at_++] == '{';
    const char close = object ? '}' : ']';
    value.kind = object ? JsonValue::Kind::Object : JsonValue::Kind::Array;
    if (take(close)) {
      return true;
    }
    do {
      if (object) {
        std::string key;
        skipSpace();
        if (!readString(key) || !take(':')) {
          return false;
        }
        value.keys.push_back(key);
      }
      value.items.emplace_back();
      if (!readValue(value.items.back(), depth + 1)) {
        return false;
      }
    } while (take(','));
    return take(close);
  }

  bool readNumber(double& number) {
    const std::size_t start = at_;
    const auto digits = [&] {
      const std::size_t first = at_;
      while (at_ < text_.size() && text_[at_] >= '0' && text_[at_] <= '9') {
        ++at_;
      }
      return at_ > first;
    };
    const auto next = [&](char wanted) { return at_ < text_.size() && text_[at_] == wanted && (++at_, true); };
    next('-');
    if (!next('0') && !digits()) {
      return false;
    }
    if (next('.') && !digits()) {
      return false;
    }
    if (next('e') || next('E')) {
      if (!next('+')) {
        next('-');
      }
      if (!digits()) {
        return false;
      }
    }
    number = std::strtod(text_.substr(start, at_ - start).c_str(), nullptr);
    return true;
  }

  bool readString(std::string& value) {
    if (at_ >= text_.size() || text_[at_] != '"') {
      return false;
    }
    for (++at_; at_ < text_.size(); ++at_) {
      const char ch = text_[at_];
      if (ch == '"') {
        ++at_;
        return true;
      }
      if (static_cast<unsigned char>(ch) < 0x20) {
        return false;
      }
      if (ch != '\\') {
        value.push_back(ch);
      } else if (!readEscape(value)) {
        return false;
      }
    }
    return false;
  }

  // From the backslash to the last character of its escape.
  bool readEscape(std::string& value) {
    if (++at_ >= text_.size()) {
      return false;
    }
    const std::string names = "\"\\/bfnrt";
    const std::size_t name = names.find(text_[at_]);
    if (name != std::string::npos) {
      value.push_back("\"\\/\b\f\n\r\t"[name]);
      return true;
    }
    unsigned int code = 0;
    if (text_[at_] != 'u' || !readHex(code)) {
      return false;
    }
    // A character outside the basic plane is written as two escapes.
    if (code >= 0xd800 && code < 0xdc00 && text_.compare(at_ + 1, 2, "\\u") == 0) {
      const std::size_t before = at_;
      unsigned int low = 0;
      at_ += 2;
      if (!readHex(low)) {
        return false;
      }
      if (low >= 0xdc00 && low < 0xe000) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
      } else {
        at_ = before;
      }
    }
    if (code < 0x80) {
      value.push_back(static_cast<char>(code));
      return true;
    }
    const int following = code < 0x800 ? 1 : code < 0x10000 ? 2 : 3;
    constexpr unsigned int kLead[] = {0, 0xc0, 0xe0, 0xf0};
    value.push_back(static_cast<char>(kLead[following] | (code >> (6 * following))));
    for (int shift = following - 1; shift >= 0; --shift) {
      value.push_back(static_cast<char>(0x80 | ((code >> (6 * shift)) & 0x3f)));
    }
    return true;
  }

  // The four hex digits after the character at_ is on; leaves at_ on the last of them.
  bool readHex(unsigned int& code) {
    code = 0;
    for (int digit = 0; digit < 4; ++digit) {
      if (++at_ >= text_.size()) {
        return false;
      }
      const char ch = text_[at_];
      const int value = ch >= '0' && ch <= '9' ? ch - '0'
          : ch >= 'a' && ch <= 'f' ? ch - 'a' + 10
          : ch >= 'A' && ch <= 'F' ? ch - 'A' + 10 : -1;
      if (value < 0) {
        return false;
      }
      code = code * 16 + static_cast<unsigned int>(value);
    }
    return true;
  }

  const std::string& text_;
  std::size_t at_ = 0;
};

std::vector<std::string> stringItems(const JsonValue& array) {
  std::vector<std::string> values;
  for (const JsonValue& item : array.items) {
    if (array.is(JsonValue::Kind::Array) && item.is(JsonValue::Kind::String)) {
      values.push_back(item.text);
    }
  }
  return values;
}

// The largest coordinate a kept seed or its pull may have: a molfile column holds none larger, and the
// force field's sums stay finite well past it.
constexpr double kMaxCoordinateAngstroms = 1.0e5;

bool isInRange(const Coordinate& coordinate) {
  return std::fabs(coordinate.x) <= kMaxCoordinateAngstroms && std::fabs(coordinate.y) <= kMaxCoordinateAngstroms &&
      std::fabs(coordinate.z) <= kMaxCoordinateAngstroms;
}

// Reads {x, y, z}; false unless each is a number no larger than kMaxCoordinateAngstroms.
bool readCoordinate(const JsonValue& value, Coordinate& coordinate) {
  coordinate = {value["x"].number, value["y"].number, value["z"].number};
  return isInRange(coordinate);
}

// The coordinates given for every atom, or none when any atom lacks finite ones.
std::vector<Coordinate> coords3dByAtomIdValue(
    const JsonValue& coordinatesById,
    const std::vector<std::string>& atomIds) {
  std::map<std::string, const JsonValue*> byId;
  for (std::size_t index = 0; index < coordinatesById.keys.size(); ++index) {
    byId[coordinatesById.keys[index]] = &coordinatesById.items[index];
  }
  std::vector<Coordinate> coordinates;
  coordinates.reserve(atomIds.size());
  for (const std::string& atomId : atomIds) {
    const auto found = byId.find(atomId);
    if (found == byId.end()) {
      return {};
    }
    const JsonValue& given = *found->second;
    const Coordinate coordinate{given["x"].number, given["y"].number, given["z"].number};
    if (!std::isfinite(coordinate.x) || !std::isfinite(coordinate.y) || !std::isfinite(coordinate.z)) {
      return {};
    }
    coordinates.push_back(coordinate);
  }
  return coordinates;
}

std::string responsePrefix(const std::string& id, const std::string& session) {
  std::string prefix = "{\"protocolVersion\":" + std::to_string(kProtocolVersion) +
                       ",\"requestId\":\"" + id + "\"";
  if (!session.empty()) {
    prefix += ",\"sessionId\":\"" + session + "\"";
  }
  prefix += ",\"type\":\"response\"";
  return prefix;
}

// Four decimals, or with `exact` enough digits that parsing gives back the same doubles.
std::string coordinateJson(const Coordinate& coordinate, bool exact) {
  std::ostringstream out;
  if (exact) {
    out << std::setprecision(std::numeric_limits<double>::max_digits10);
  } else {
    out << std::fixed << std::setprecision(4);
  }
  out << "{\"x\":" << coordinate.x
      << ",\"y\":" << coordinate.y
      << ",\"z\":" << coordinate.z << "}";
  return out.str();
}

std::string coordinatesByAtomJson(
    const std::vector<std::string>& atomIds,
    const std::vector<Coordinate>& coordinates,
    bool exact) {
  std::ostringstream out;
  out << "{";
  for (std::size_t index = 0; index < atomIds.size() && index < coordinates.size(); ++index) {
    if (index > 0) {
      out << ",";
    }
    out << "\"" << jsonEscape(atomIds[index]) << "\":" << coordinateJson(coordinates[index], exact);
  }
  out << "}";
  return out.str();
}

std::string selectedAtomIdsJson(const std::vector<std::string>& atomIds, int index) {
  if (index < 0 || static_cast<std::size_t>(index) >= atomIds.size()) {
    return "[]";
  }
  return "[\"" + jsonEscape(atomIds[static_cast<std::size_t>(index)]) + "\"]";
}

std::vector<std::string> splitLines(const std::string& value) {
  std::vector<std::string> lines;
  std::string line;
  std::istringstream stream(value);
  while (std::getline(stream, line)) {
    if (!line.empty() && line.back() == '\r') {
      line.pop_back();
    }
    lines.push_back(line);
  }
  return lines;
}

int intField(const std::string& line, std::size_t start, std::size_t length, int fallback = 0) {
  if (start >= line.size()) {
    return fallback;
  }
  const std::string raw = line.substr(start, std::min(length, line.size() - start));
  char* parsedEnd = nullptr;
  const long value = std::strtol(raw.c_str(), &parsedEnd, 10);
  return parsedEnd == raw.c_str() ? fallback : static_cast<int>(value);
}

std::string stringField(const std::string& line, std::size_t start, std::size_t length) {
  if (start >= line.size()) {
    return "";
  }
  std::string raw = line.substr(start, std::min(length, line.size() - start));
  const std::size_t first = raw.find_first_not_of(" \t\r\n");
  if (first == std::string::npos) {
    return "";
  }
  const std::size_t last = raw.find_last_not_of(" \t\r\n");
  return raw.substr(first, last - first + 1);
}

double doubleField(const std::string& line, std::size_t start, std::size_t length, double fallback = 0.0) {
  const std::string raw = stringField(line, start, length);
  if (raw.empty()) {
    return fallback;
  }
  char* parsedEnd = nullptr;
  const double value = std::strtod(raw.c_str(), &parsedEnd);
  return parsedEnd == raw.c_str() ? fallback : value;
}

int molfileBondOrder(int order) {
  switch (order) {
    case 2:
      return 2;
    case 3:
      return 3;
    default:
      return 1;
  }
}

int chargeFromV2000AtomCode(int code) {
  switch (code) {
    case 1:
      return 3;
    case 2:
      return 2;
    case 3:
      return 1;
    case 5:
      return -1;
    case 6:
      return -2;
    case 7:
      return -3;
    default:
      return 0;
  }
}

// The mass number an atom line's mass difference gives: the element's rounded mass and the difference.
int isotopeFromMassDifference(const std::string& element, int difference) {
  const unsigned char atomicNumber = Avogadro::Core::Elements::atomicNumberFromSymbol(element);
  if (difference == 0 || atomicNumber == Avogadro::InvalidElement || atomicNumber == 0) {
    return 0;
  }
  return static_cast<int>(std::lround(Avogadro::Core::Elements::mass(atomicNumber))) + difference;
}

bool isNumberField(const std::string& line, std::size_t start, std::size_t length) {
  const std::string raw = stringField(line, start, length);
  char* parsedEnd = nullptr;
  const double value = std::strtod(raw.c_str(), &parsedEnd);
  return !raw.empty() && *parsedEnd == '\0' && std::isfinite(value);
}

MolfileGeometry parseMolfileGeometry(
    const std::string& molfile,
    const std::vector<std::string>& atomIds) {
  MolfileGeometry geometry;
  const std::vector<std::string> lines = splitLines(molfile);
  std::size_t countsIndex = std::string::npos;
  int atomCount = 0;
  int bondCount = 0;
  for (std::size_t index = 0; index < lines.size(); ++index) {
    // V2000 ONLY: the atom/bond blocks below are read as V2000 fixed columns. A V3000 counts line
    // carries 0 in these columns (real counts live in "M  V30 COUNTS"), so matching it here would
    // mis-read the file; createSession rejects V3000 up front, and this keeps the parser honest.
    if (lines[index].find("V2000") == std::string::npos) {
      continue;
    }
    atomCount = intField(lines[index], 0, 3);
    bondCount = intField(lines[index], 3, 3);
    if (atomCount > 0) {
      countsIndex = index;
      break;
    }
  }
  if (countsIndex == std::string::npos || atomCount <= 0) {
    geometry.problem = "the molfile has no V2000 atoms";
    return geometry;
  }
  const auto note = [&](const std::string& problem) {
    if (geometry.problem.empty()) {
      geometry.problem = problem;
    }
  };
  geometry.formalCharges.resize(static_cast<std::size_t>(atomCount), 0);
  geometry.isotopes.resize(static_cast<std::size_t>(atomCount), 0);

  const std::size_t atomLineStart = countsIndex + 1;
  for (int atomIndex = 0; atomIndex < atomCount && atomLineStart + atomIndex < lines.size(); ++atomIndex) {
    const std::string& line = lines[atomLineStart + atomIndex];
    geometry.coordinates.push_back({
        doubleField(line, 0, 10),
        doubleField(line, 10, 10),
        doubleField(line, 20, 10)});
    const std::string element = stringField(line, 31, 3);
    geometry.elements.push_back(element.empty() ? "C" : element);
    geometry.formalCharges[static_cast<std::size_t>(atomIndex)] =
        chargeFromV2000AtomCode(intField(line, 36, 3, 0));
    geometry.isotopes[static_cast<std::size_t>(atomIndex)] =
        isotopeFromMassDifference(geometry.elements.back(), intField(line, 34, 2, 0));
    if (element.empty() || !isNumberField(line, 0, 10) || !isNumberField(line, 10, 10) || !isNumberField(line, 20, 10)) {
      note("molfile atom " + std::to_string(atomIndex + 1) + " has no element or a coordinate that is not a number");
    }
  }
  if (geometry.coordinates.size() < static_cast<std::size_t>(atomCount)) {
    note("the molfile ends before its last atom");
  }

  const std::size_t bondLineStart = atomLineStart + static_cast<std::size_t>(atomCount);
  for (int bondIndex = 0; bondIndex < bondCount && bondLineStart + bondIndex < lines.size(); ++bondIndex) {
    const std::string& line = lines[bondLineStart + bondIndex];
    const int from = intField(line, 0, 3) - 1;
    const int to = intField(line, 3, 3) - 1;
    if (from < 0 || to < 0 || from >= atomCount || to >= atomCount) {
      note("molfile bond " + std::to_string(bondIndex + 1) + " names an atom the molfile lacks");
      continue;
    }
    const int order = intField(line, 6, 3, 1);
    geometry.bonds.push_back({from, to, molfileBondOrder(order), order == 4});
  }
  if (bondLineStart + static_cast<std::size_t>(std::max(0, bondCount)) > lines.size()) {
    note("the molfile ends before its last bond");
  }

  bool chgLineSeen = false;
  bool isoLineSeen = false;
  for (std::size_t lineIndex = bondLineStart + static_cast<std::size_t>(bondCount);
       lineIndex < lines.size();
       ++lineIndex) {
    const std::string& line = lines[lineIndex];
    if (line.rfind("M  END", 0) == 0) {
      break;
    }
    const bool isotopeLine = line.rfind("M  ISO", 0) == 0;
    if (line.rfind("M  CHG", 0) != 0 && !isotopeLine) {
      continue;
    }
    if (!isotopeLine && !chgLineSeen) {
      std::fill(geometry.formalCharges.begin(), geometry.formalCharges.end(), 0);
      chgLineSeen = true;
    }
    if (isotopeLine && !isoLineSeen) {
      // The first "M  ISO" line replaces every mass difference of the atom lines.
      std::fill(geometry.isotopes.begin(), geometry.isotopes.end(), 0);
      isoLineSeen = true;
    }
    std::istringstream fields(line.substr(6));
    int pairCount = 0;
    fields >> pairCount;
    for (int pairIndex = 0; pairIndex < pairCount; ++pairIndex) {
      int atomNumber = 0;
      int value = 0;
      fields >> atomNumber >> value;
      if (atomNumber >= 1 && atomNumber <= atomCount) {
        (isotopeLine ? geometry.isotopes : geometry.formalCharges)[static_cast<std::size_t>(atomNumber - 1)] = value;
      }
    }
  }

  if (!atomIds.empty() && geometry.coordinates.size() > atomIds.size()) {
    geometry.coordinates.resize(atomIds.size());
    geometry.elements.resize(atomIds.size());
    geometry.formalCharges.resize(atomIds.size());
    geometry.isotopes.resize(atomIds.size());
  }
  return geometry;
}

void emitOk(std::ostream& out, const std::string& id, const std::string& session, const std::string& result = "") {
  out << responsePrefix(id, session) << ",\"ok\":true";
  if (!result.empty()) {
    out << ",\"result\":" << result;
  }
  out << "}" << std::endl;
}

void emitError(std::ostream& out, const std::string& id, const std::string& session, const std::string& message) {
  out << responsePrefix(id, session)
            << ",\"ok\":false,\"error\":\"" << jsonEscape(message) << "\"}" << std::endl;
}

void emitReadyEvent(
    std::ostream& out,
    const std::string& id,
    const std::string& session,
    const std::vector<std::string>& atomIds,
    const std::vector<Coordinate>& coordinates,
    bool exact) {
  out << "{\"protocolVersion\":" << kProtocolVersion
            << ",\"requestId\":\"" << id << ".event\",\"sessionId\":\"" << session
            << "\",\"type\":\"event\",\"eventType\":\"ready\","
            << "\"capabilities\":{\"headlessPhysics\":true,"
            << "\"worldSpaceDrag\":true,\"frontendRendering\":true,"
            << "\"autoOptimize\":true,\"forceField\":\"UFF\"},"
            << "\"coordinateRevision\":0,"
            << "\"coords3dByAtomId\":" << coordinatesByAtomJson(atomIds, coordinates, exact) << "}"
            << std::endl;
}

void emitEvent(std::ostream& out, const std::string& id, const std::string& session, const std::string& eventType) {
  out << "{\"protocolVersion\":" << kProtocolVersion << ",\"requestId\":\"" << id
            << ".event\",\"sessionId\":\"" << session
            << "\",\"type\":\"event\",\"eventType\":\"" << eventType << "\"}" << std::endl;
}

void emitEnergyChanged(
    std::ostream& out,
    const std::string& id,
    const std::string& session,
    const ForceFieldReport& report) {
  out << "{\"protocolVersion\":" << kProtocolVersion << ",\"requestId\":\"" << id
            << ".event\",\"sessionId\":\"" << session
            << "\",\"type\":\"event\",\"eventType\":\"energyChanged\","
            << "\"energy\":" << jsonNumber(report.energy)
            << ",\"forceField\":" << forceFieldJson(report) << "}" << std::endl;
}

void emitCoordinatesChanged(
    std::ostream& out,
    const std::string& id,
    const std::string& session,
    unsigned int coordinateRevision,
    const std::vector<std::string>& atomIds,
    const std::vector<Coordinate>& coordinates,
    const std::string& reason,
    bool exact = false) {
  out << "{\"protocolVersion\":" << kProtocolVersion << ",\"requestId\":\"" << id
            << ".event\",\"sessionId\":\"" << session
            << "\",\"type\":\"event\",\"eventType\":\"coordinatesChanged\","
            << "\"coordinateRevision\":" << coordinateRevision
            << ",\"reason\":\"" << jsonEscape(reason) << "\""
            << ",\"coords3dByAtomId\":" << coordinatesByAtomJson(atomIds, coordinates, exact) << "}" << std::endl;
}

void emitCommit(
    std::ostream& out,
    const std::string& id,
    const std::string& session,
    unsigned int coordinateRevision,
    const std::string& graphSignature,
    const std::string& bondSignature,
    const std::vector<std::string>& atomIds,
    const std::vector<Coordinate>& coordinates,
    const ForceFieldReport& report,
    bool exact) {
  out << responsePrefix(id, session)
            << ",\"ok\":true,\"result\":{\"sessionId\":\"" << session
            << "\",\"coords3dByAtomId\":" << coordinatesByAtomJson(atomIds, coordinates, exact) << ","
            << "\"coordinateRevision\":" << coordinateRevision
            << ",\"graphSignature\":\"" << jsonEscape(graphSignature)
            << "\",\"bondSignature\":\"" << jsonEscape(bondSignature)
            << "\",\"engine\":{\"name\":\"" << kEngineName << "\",\"version\":\"" << kEngineVersion << "\","
            << "\"sourceCommit\":\"" << CHEMDRAFT_AVOGADRO3D_AVOGADRO_COMMIT << "\"},"
            << "\"forceField\":" << forceFieldJson(report) << ","
            << "\"warnings\":" << warningsJson(report) << "}}"
            << std::endl;
}

std::vector<Coordinate> defaultCoordinatesForAtoms(const std::vector<std::string>& atomIds) {
  std::vector<Coordinate> coordinates;
  coordinates.reserve(atomIds.size());
  for (std::size_t index = 0; index < atomIds.size(); ++index) {
    coordinates.push_back({
        static_cast<double>(index % 12) * 1.4,
        static_cast<double>(index / 12) * 1.2,
        (static_cast<int>(index % 5) - 2) * 0.08});
  }
  return coordinates;
}

std::vector<std::string> defaultElementsForAtoms(const std::vector<std::string>& atomIds) {
  return std::vector<std::string>(atomIds.size(), "C");
}

int atomIndexForId(const std::vector<std::string>& atomIds, const std::string& atomId) {
  for (std::size_t index = 0; index < atomIds.size(); ++index) {
    if (atomIds[index] == atomId) {
      return static_cast<int>(index);
    }
  }
  return -1;
}

// An ordinary session's drag target: any part that is not a finite number leaves the atom where it is.
Coordinate targetCoordinateFromRequest(const JsonValue& request, const Coordinate& fallback) {
  const JsonValue& target = request["target"];
  const auto read = [&](const char* axis, double otherwise) {
    return target[axis].is(JsonValue::Kind::Number) ? target[axis].number : otherwise;
  };
  const Coordinate coordinate{read("x", fallback.x), read("y", fallback.y), read("z", fallback.z)};
  return std::isfinite(coordinate.x) && std::isfinite(coordinate.y) && std::isfinite(coordinate.z)
      ? coordinate
      : fallback;
}

bool allCoordinatesFinite(const std::vector<Coordinate>& coordinates) {
  for (const Coordinate& coordinate : coordinates) {
    if (!std::isfinite(coordinate.x) || !std::isfinite(coordinate.y) || !std::isfinite(coordinate.z)) {
      return false;
    }
  }
  return true;
}

void addDeterministicDepthJitter(std::vector<Coordinate>& coordinates) {
  bool hasDepth = false;
  for (const Coordinate& coordinate : coordinates) {
    if (std::fabs(coordinate.z) > 1.0e-6) {
      hasDepth = true;
      break;
    }
  }
  if (hasDepth) {
    return;
  }
  for (std::size_t index = 0; index < coordinates.size(); ++index) {
    coordinates[index].z = (static_cast<int>(index % 7) - 3) * 0.045;
  }
}

// How far from one plane every atom may lie for a shape to count as flat, and how far leavePlane moves
// an atom out of it at most.
constexpr double kFlatToleranceAngstroms = 0.01;
constexpr double kLeavePlaneAngstroms = 0.03;

// The normal of the plane every atom lies in, or zero when the shape is not flat (or has under three
// atoms, whose forces lie along their bond in any case).
Eigen::Vector3d flatShapeNormal(const std::vector<Coordinate>& coordinates) {
  const auto at = [&](std::size_t index) {
    return Eigen::Vector3d(coordinates[index].x, coordinates[index].y, coordinates[index].z);
  };
  if (coordinates.size() < 3) {
    return Eigen::Vector3d::Zero();
  }
  // The plane: the first atom, the one furthest from it, and the one furthest from the line through both.
  const Eigen::Vector3d origin = at(0);
  Eigen::Vector3d along = Eigen::Vector3d::Zero();
  for (std::size_t index = 1; index < coordinates.size(); ++index) {
    if ((at(index) - origin).norm() > along.norm()) {
      along = at(index) - origin;
    }
  }
  if (!(along.norm() > kFlatToleranceAngstroms)) {
    return Eigen::Vector3d::Zero();
  }
  along.normalize();
  Eigen::Vector3d normal = Eigen::Vector3d::Zero();
  for (std::size_t index = 1; index < coordinates.size(); ++index) {
    const Eigen::Vector3d candidate = along.cross(at(index) - origin);
    if (candidate.norm() > normal.norm()) {
      normal = candidate;
    }
  }
  if (!(normal.norm() > kFlatToleranceAngstroms)) {
    // Every atom on one line: any direction across it leaves it.
    normal = along.cross(std::fabs(along.x()) < 0.9 ? Eigen::Vector3d::UnitX() : Eigen::Vector3d::UnitY());
  }
  normal.normalize();
  for (std::size_t index = 0; index < coordinates.size(); ++index) {
    if (!(std::fabs((at(index) - origin).dot(normal)) <= kFlatToleranceAngstroms)) {
      return Eigen::Vector3d::Zero();
    }
  }
  return normal;
}

// Moves each free atom of a flat shape a little along `normal`, by a fixed pattern over the atom order.
// In a flat shape every force lies in the plane, so without this no optimization can leave it.
void leavePlane(
    std::vector<Coordinate>& coordinates,
    const std::vector<bool>& mobileAtoms,
    const Eigen::Vector3d& normal) {
  for (std::size_t index = 0; index < coordinates.size(); ++index) {
    if (index < mobileAtoms.size() && !mobileAtoms[index]) {
      continue;
    }
    const double offset = (static_cast<int>(index % 7) - 3) * (kLeavePlaneAngstroms / 3.0);
    coordinates[index].x += normal.x() * offset;
    coordinates[index].y += normal.y() * offset;
    coordinates[index].z += normal.z() * offset;
  }
}

double coordinateDistance(const Coordinate& a, const Coordinate& b) {
  const double dx = a.x - b.x;
  const double dy = a.y - b.y;
  const double dz = a.z - b.z;
  return std::sqrt(dx * dx + dy * dy + dz * dz);
}

Coordinate centroidForIndices(
    const std::vector<Coordinate>& coordinates,
    const std::vector<int>& indices) {
  Coordinate centroid{0.0, 0.0, 0.0};
  if (indices.empty()) {
    return centroid;
  }
  for (const int index : indices) {
    const Coordinate& coordinate = coordinates[static_cast<std::size_t>(index)];
    centroid.x += coordinate.x;
    centroid.y += coordinate.y;
    centroid.z += coordinate.z;
  }
  const double scale = 1.0 / static_cast<double>(indices.size());
  centroid.x *= scale;
  centroid.y *= scale;
  centroid.z *= scale;
  return centroid;
}

// riders (null, the default, for none) are atoms that go with the dragged one: like it, they are left
// out of the fit and stay where they are. mostMove is how far the removal may move an atom: with more drift
// than that only part of it goes. The best fit of a small bent molecule can flip from one frame to the next.
void removeOptimizerRigidBodyDrift(
    const std::vector<Coordinate>& reference,
    std::vector<Coordinate>& coordinates,
    int draggedIndex,
    const Coordinate* draggedTarget,
    const std::vector<int>* riders = nullptr,
    double mostMove = std::numeric_limits<double>::infinity()) {
  const auto rides = [&](int index) {
    return riders != nullptr && std::find(riders->begin(), riders->end(), index) != riders->end();
  };
  if (reference.size() != coordinates.size() || coordinates.size() < 2) {
    if (draggedTarget != nullptr && draggedIndex >= 0 && static_cast<std::size_t>(draggedIndex) < coordinates.size()) {
      coordinates[static_cast<std::size_t>(draggedIndex)] = *draggedTarget;
    }
    return;
  }

  std::vector<int> fitIndices;
  fitIndices.reserve(coordinates.size());
  for (std::size_t index = 0; index < coordinates.size(); ++index) {
    if (static_cast<int>(index) != draggedIndex && !rides(static_cast<int>(index))) {
      fitIndices.push_back(static_cast<int>(index));
    }
  }
  if (fitIndices.empty()) {
    if (draggedTarget != nullptr && draggedIndex >= 0 && static_cast<std::size_t>(draggedIndex) < coordinates.size()) {
      coordinates[static_cast<std::size_t>(draggedIndex)] = *draggedTarget;
    }
    return;
  }

  const Coordinate currCentroid = centroidForIndices(coordinates, fitIndices);
  const Coordinate refCentroid = centroidForIndices(reference, fitIndices);
  const std::vector<Coordinate> drifted = std::isfinite(mostMove) ? coordinates : std::vector<Coordinate>();
  Eigen::Matrix3d turned = Eigen::Matrix3d::Identity();
  std::vector<Coordinate> riderPlaces;
  if (riders != nullptr) {
    for (const int rider : *riders) {
      riderPlaces.push_back(coordinates[static_cast<std::size_t>(rider)]);
    }
  }

  if (fitIndices.size() >= 3) {
    Eigen::Matrix3d covariance = Eigen::Matrix3d::Zero();
    for (const int index : fitIndices) {
      const Coordinate& current = coordinates[static_cast<std::size_t>(index)];
      const Coordinate& ref = reference[static_cast<std::size_t>(index)];
      const Eigen::Vector3d currentVector(
          current.x - currCentroid.x,
          current.y - currCentroid.y,
          current.z - currCentroid.z);
      const Eigen::Vector3d refVector(
          ref.x - refCentroid.x,
          ref.y - refCentroid.y,
          ref.z - refCentroid.z);
      covariance += currentVector * refVector.transpose();
    }
    const Eigen::JacobiSVD<Eigen::Matrix3d> svd(
        covariance,
        Eigen::ComputeFullU | Eigen::ComputeFullV);
    const Eigen::Matrix3d u = svd.matrixU();
    const Eigen::Matrix3d v = svd.matrixV();
    Eigen::Matrix3d handedness = Eigen::Matrix3d::Identity();
    if ((v * u.transpose()).determinant() < 0.0) {
      handedness(2, 2) = -1.0;
    }
    const Eigen::Matrix3d rotation = v * handedness * u.transpose();
    turned = rotation;
    for (Coordinate& coordinate : coordinates) {
      const Eigen::Vector3d current(
          coordinate.x - currCentroid.x,
          coordinate.y - currCentroid.y,
          coordinate.z - currCentroid.z);
      const Eigen::Vector3d aligned = rotation * current +
          Eigen::Vector3d(refCentroid.x, refCentroid.y, refCentroid.z);
      coordinate.x = aligned.x();
      coordinate.y = aligned.y();
      coordinate.z = aligned.z();
    }
  } else
  {
    const double dx = refCentroid.x - currCentroid.x;
    const double dy = refCentroid.y - currCentroid.y;
    const double dz = refCentroid.z - currCentroid.z;
    for (Coordinate& coordinate : coordinates) {
      coordinate.x += dx;
      coordinate.y += dy;
      coordinate.z += dz;
    }
  }

  if (!drifted.empty()) {
    double farthest = 0.0;
    for (const int index : fitIndices) {
      farthest = std::max(
          farthest,
          coordinateDistance(drifted[static_cast<std::size_t>(index)], coordinates[static_cast<std::size_t>(index)]));
    }
    if (farthest > mostMove) {
      const double share = mostMove / farthest;
      const Eigen::AngleAxisd whole(turned);
      const Eigen::Matrix3d part = Eigen::AngleAxisd(whole.angle() * share, whole.axis()).toRotationMatrix();
      const Eigen::Vector3d center(currCentroid.x, currCentroid.y, currCentroid.z);
      const Eigen::Vector3d shift =
          share * (Eigen::Vector3d(refCentroid.x, refCentroid.y, refCentroid.z) - center);
      for (std::size_t index = 0; index < coordinates.size(); ++index) {
        const Eigen::Vector3d current(drifted[index].x, drifted[index].y, drifted[index].z);
        const Eigen::Vector3d moved = part * (current - center) + center + shift;
        coordinates[index] = {moved.x(), moved.y(), moved.z()};
      }
    }
  }

  for (std::size_t index = 0; index < riderPlaces.size(); ++index) {
    coordinates[static_cast<std::size_t>((*riders)[index])] = riderPlaces[index];
  }
  if (draggedTarget != nullptr && draggedIndex >= 0 && static_cast<std::size_t>(draggedIndex) < coordinates.size()) {
    coordinates[static_cast<std::size_t>(draggedIndex)] = *draggedTarget;
  }
}

std::vector<int> graphDistances(
    std::size_t atomCount,
    const std::vector<Bond>& bonds,
    int startIndex) {
  std::vector<int> distances(atomCount, std::numeric_limits<int>::max());
  if (startIndex < 0 || static_cast<std::size_t>(startIndex) >= atomCount) {
    return distances;
  }
  distances[static_cast<std::size_t>(startIndex)] = 0;
  bool changed = true;
  while (changed) {
    changed = false;
    for (const Bond& bond : bonds) {
      if (bond.from < 0 || bond.to < 0 ||
          static_cast<std::size_t>(bond.from) >= atomCount ||
          static_cast<std::size_t>(bond.to) >= atomCount) {
        continue;
      }
      const int fromDistance = distances[static_cast<std::size_t>(bond.from)];
      const int toDistance = distances[static_cast<std::size_t>(bond.to)];
      if (fromDistance != std::numeric_limits<int>::max() &&
          fromDistance + 1 < toDistance) {
        distances[static_cast<std::size_t>(bond.to)] = fromDistance + 1;
        changed = true;
      }
      if (toDistance != std::numeric_limits<int>::max() &&
          toDistance + 1 < fromDistance) {
        distances[static_cast<std::size_t>(bond.from)] = toDistance + 1;
        changed = true;
      }
    }
  }
  return distances;
}

// Atoms reachable from `start` over `bonds` without ever traversing the (bondA,bondB) edge.
// Used for ring detection (does the far axis atom come back?), for side selection, and for a ligand's
// branch (HeldStereo).
std::vector<int> reachableExcludingBond(
    std::size_t atomCount,
    const std::vector<Bond>& bonds,
    int start,
    int bondA,
    int bondB) {
  std::vector<int> result;
  if (start < 0 || static_cast<std::size_t>(start) >= atomCount) {
    return result;
  }
  std::vector<char> seen(atomCount, 0);
  std::vector<int> stack;
  seen[static_cast<std::size_t>(start)] = 1;
  stack.push_back(start);
  while (!stack.empty()) {
    const int current = stack.back();
    stack.pop_back();
    result.push_back(current);
    for (const Bond& bond : bonds) {
      if ((bond.from == bondA && bond.to == bondB) || (bond.from == bondB && bond.to == bondA)) {
        continue; // never cross the bond being cut
      }
      int next = -1;
      if (bond.from == current) {
        next = bond.to;
      } else if (bond.to == current) {
        next = bond.from;
      } else {
        continue;
      }
      if (next < 0 || static_cast<std::size_t>(next) >= atomCount || seen[static_cast<std::size_t>(next)]) {
        continue;
      }
      seen[static_cast<std::size_t>(next)] = 1;
      stack.push_back(next);
    }
  }
  return result;
}

// The atoms bonded to `atom` and to nothing else.
std::vector<int> terminalLigands(std::size_t atomCount, const std::vector<Bond>& bonds, int atom) {
  std::vector<int> degree(atomCount, 0);
  std::vector<int> ligands;
  for (const Bond& bond : bonds) {
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= atomCount || static_cast<std::size_t>(bond.to) >= atomCount) {
      continue;
    }
    ++degree[static_cast<std::size_t>(bond.from)];
    ++degree[static_cast<std::size_t>(bond.to)];
    if (bond.from == atom || bond.to == atom) {
      ligands.push_back(bond.from == atom ? bond.to : bond.from);
    }
  }
  ligands.erase(
      std::remove_if(
          ligands.begin(),
          ligands.end(),
          [&](int ligand) { return degree[static_cast<std::size_t>(ligand)] != 1; }),
      ligands.end());
  return ligands;
}

double graphInfluence(int graphDistance, std::size_t index, int draggedIndex) {
  if (graphDistance == 0) {
    return 1.0;
  }
  if (graphDistance == 1) {
    return 0.42;
  }
  if (graphDistance == 2) {
    return 0.18;
  }
  if (graphDistance == 3) {
    return 0.075;
  }
  if (graphDistance != std::numeric_limits<int>::max()) {
    return 0.025;
  }
  const int fallbackDistance = std::abs(static_cast<int>(index) - draggedIndex);
  return 0.08 / static_cast<double>(fallbackDistance + 1);
}

void applyProtocolScoutDrag(
    std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds,
    int draggedIndex,
    double dx,
    double dy) {
  if (draggedIndex < 0 || static_cast<std::size_t>(draggedIndex) >= coordinates.size()) {
    return;
  }
  const double moveX = dx;
  const double moveY = dy;
  const std::vector<int> distances = graphDistances(coordinates.size(), bonds, draggedIndex);
  for (std::size_t index = 0; index < coordinates.size(); ++index) {
    const double influence = graphInfluence(distances[index], index, draggedIndex);
    coordinates[index].x += moveX * influence;
    coordinates[index].y += moveY * influence;
    coordinates[index].z += 0.003 * influence;
  }
}

double radiusOfGyration(const std::vector<Coordinate>& coordinates) {
  if (coordinates.empty()) {
    return 0.0;
  }
  Coordinate center{0.0, 0.0, 0.0};
  for (const Coordinate& coordinate : coordinates) {
    center.x += coordinate.x;
    center.y += coordinate.y;
    center.z += coordinate.z;
  }
  const double count = static_cast<double>(coordinates.size());
  center.x /= count;
  center.y /= count;
  center.z /= count;

  double sumSquared = 0.0;
  for (const Coordinate& coordinate : coordinates) {
    const double dx = coordinate.x - center.x;
    const double dy = coordinate.y - center.y;
    const double dz = coordinate.z - center.z;
    sumSquared += dx * dx + dy * dy + dz * dz;
  }
  return std::sqrt(sumSquared / count);
}

std::vector<double> bondLengths(
    const std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds) {
  std::vector<double> lengths;
  lengths.reserve(bonds.size());
  for (const Bond& bond : bonds) {
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= coordinates.size() ||
        static_cast<std::size_t>(bond.to) >= coordinates.size()) {
      lengths.push_back(0.0);
      continue;
    }
    lengths.push_back(coordinateDistance(
        coordinates[static_cast<std::size_t>(bond.from)],
        coordinates[static_cast<std::size_t>(bond.to)]));
  }
  return lengths;
}

double maxBondStretch(
    const std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths) {
  double maxStretch = 1.0;
  for (std::size_t bondIndex = 0; bondIndex < bonds.size(); ++bondIndex) {
    const Bond& bond = bonds[bondIndex];
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= coordinates.size() ||
        static_cast<std::size_t>(bond.to) >= coordinates.size()) {
      continue;
    }
    const double restLength = bondIndex < restLengths.size() ? restLengths[bondIndex] : 0.0;
    if (restLength <= 0.001) {
      continue;
    }
    const double currentLength = coordinateDistance(
        coordinates[static_cast<std::size_t>(bond.from)],
        coordinates[static_cast<std::size_t>(bond.to)]);
    maxStretch = std::max(maxStretch, currentLength / restLength);
  }
  return maxStretch;
}

double minBondCompression(
    const std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths) {
  double minCompression = 1.0;
  for (std::size_t bondIndex = 0; bondIndex < bonds.size(); ++bondIndex) {
    const Bond& bond = bonds[bondIndex];
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= coordinates.size() ||
        static_cast<std::size_t>(bond.to) >= coordinates.size()) {
      continue;
    }
    const double restLength = bondIndex < restLengths.size() ? restLengths[bondIndex] : 0.0;
    if (restLength <= 0.001) {
      continue;
    }
    const double currentLength = coordinateDistance(
        coordinates[static_cast<std::size_t>(bond.from)],
        coordinates[static_cast<std::size_t>(bond.to)]);
    minCompression = std::min(minCompression, currentLength / restLength);
  }
  return minCompression;
}

double maxAnchoredAtomMovement(
    const std::vector<Coordinate>& before,
    const std::vector<Coordinate>& after,
    const std::vector<bool>& mobileAtoms) {
  double maxMovement = 0.0;
  const std::size_t count = std::min(before.size(), after.size());
  for (std::size_t index = 0; index < count; ++index) {
    if (index < mobileAtoms.size() && mobileAtoms[index]) {
      continue;
    }
    maxMovement = std::max(maxMovement, coordinateDistance(before[index], after[index]));
  }
  return maxMovement;
}

bool isHydrogenElement(const std::string& element) {
  return element == "H" || element == "D" || element == "T";
}

// The shape the molecule had before the current pull: the drag's reference coordinates, taken at
// beginDrag. A step that starts from a reset optimizer is measured against it as well as against the
// shape the step started from, to tell a recovery from the pull apart from a collapse
// (collapseIsStretchRecovery).
// It is not where `restLengths` come from. Those are the bond lengths of the session's seed coordinates
// (the drawing as sent, at about 1.45 A a bond), neither this shape's lengths nor the force field's
// equilibrium lengths: a hydrogen drawn with the bond tool seeds its bond near 1.45 A, where UFF puts an
// X-H bond near 1.0-1.1 A.
// It is built once per request (a drag frame, or the settle) with what stays the same for every step
// of the pull, so that the O(n^2) checks of each step (foldsAgainstPrePullShape,
// prePullRadiusCreditingDragFolds) read it instead of comparing element strings or rebuilding the bond
// graph inside their loops: which atoms are heavy (not H, D or T), each atom's bonded atoms, and the
// shape's radius of gyration. `usable` is false when the shape cannot be measured (elements missing, or
// a coordinate that is not finite); no recovery is let through then.
struct PrePullShape {
  PrePullShape(
      const std::vector<Coordinate>& shapeCoordinates,
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds)
      : coordinates(shapeCoordinates),
        heavy(shapeCoordinates.size(), false),
        neighbors(shapeCoordinates.size()) {
    const std::size_t atomCount = shapeCoordinates.size();
    if (elements.size() < atomCount || !allCoordinatesFinite(shapeCoordinates)) {
      return;
    }
    for (std::size_t index = 0; index < atomCount; ++index) {
      heavy[index] = !isHydrogenElement(elements[index]);
    }
    for (const Bond& bond : bonds) {
      if (bond.from < 0 || bond.to < 0 ||
          static_cast<std::size_t>(bond.from) >= atomCount ||
          static_cast<std::size_t>(bond.to) >= atomCount) {
        continue;
      }
      neighbors[static_cast<std::size_t>(bond.from)].push_back(static_cast<std::size_t>(bond.to));
      neighbors[static_cast<std::size_t>(bond.to)].push_back(static_cast<std::size_t>(bond.from));
    }
    radius = radiusOfGyration(shapeCoordinates);
    usable = true;
  }

  const std::vector<Coordinate>& coordinates;
  std::vector<bool> heavy;
  std::vector<std::vector<std::size_t>> neighbors;
  double radius = 0.0;
  bool usable = false;
};

// How stretched the bonds are as a whole, against their seed lengths (restLengths): the sum over bonds
// of the longer of each bond's length and its seed length, over the sum of the seed lengths. It is 1
// when no bond is longer than its seed length. A bond shorter than its seed length counts at its seed
// length, so compressing a bond never lowers it.
double bondStretchScale(
    const std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths) {
  double stretchedSum = 0.0;
  double restSum = 0.0;
  for (std::size_t bondIndex = 0; bondIndex < bonds.size(); ++bondIndex) {
    const Bond& bond = bonds[bondIndex];
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= coordinates.size() ||
        static_cast<std::size_t>(bond.to) >= coordinates.size()) {
      continue;
    }
    const double restLength = bondIndex < restLengths.size() ? restLengths[bondIndex] : 0.0;
    if (restLength <= 0.001) {
      continue;
    }
    const double currentLength = coordinateDistance(
        coordinates[static_cast<std::size_t>(bond.from)],
        coordinates[static_cast<std::size_t>(bond.to)]);
    stretchedSum += std::max(currentLength, restLength);
    restSum += restLength;
  }
  return restSum > 0.0 ? stretchedSum / restSum : 1.0;
}

// The shortest a bond may end in a step let through as a recovery from a pull, as a fraction of the
// shorter of its seed length and its length before the pull. The length before the pull is where the
// force field had relaxed the bond, so a bond going back to its natural length clears the floor even
// when its seed length is far longer (an X-H bond, natural near 0.68-0.76 of its seed length). A bond
// that starts the step below its floor may end below it too, but no shorter than it started.
constexpr double kRecoveryMinBondCompression = 0.75;

// In a step let through only thanks to a recovery chance, two heavy atoms bonded to the same atom (a
// 1-3 pair) may end at most this many angstroms closer than the same two atoms were before the pull
// (foldsAgainstPrePullShape). A recovery may bend angles on the way back: closing a 109.5 degree angle
// between 1.5 A bonds to 90 degrees brings its end atoms 0.33 A closer, and closing it to about 80
// degrees brings them 0.5 A closer. An atom that folds onto another, or passes through it, comes far
// closer: the steps this refuses in a pull of propyne's middle carbon would have taken its end
// carbons from 2.67 A apart before the pull to 1.26-1.44 A. Heavy atoms further apart in the bond
// graph are held to this margin only down to kRecoveryContactFloorAngstroms.
constexpr double kRecoveryNonbondedMarginAngstroms = 0.5;

// Two heavy atoms that share neither a bond nor a bonded atom (three or more bonds apart, or not
// connected) may end a recovery step as close as the smaller of their distance before the pull less
// kRecoveryNonbondedMarginAngstroms and this many angstroms (foldsAgainstPrePullShape). Turning about a
// bond moves such a pair much further than bending an angle moves a 1-3 pair: anti to gauche takes
// butane's end carbons from 3.84 A to about 3.1 A. Measured on native builds in a direction sweep (every
// heavy atom pulled 4 A along each of the 26 directions of a cube, both drag modes, as
// smoke-engine3d-hard-pull.mjs pulls) of butane, pentane, hexane, cyclohexane and diethyl ether drawn
// as heavy atoms, and butane with its hydrogens drawn in:
//  - held to the 0.5 A margin alone, ordinary turns were refused: the settle was refused in 23 of
//    butane's 208 pulls, 16 of pentane's 260, 16 of hexane's 312 and 29 of diethyl ether's 260,
//    against 2, 0, 0 and 0 with this floor (butane's 2 are refused by a 1-3 pair);
//  - real conformers keep such pairs further apart. Relaxed by the engine's UFF, heavy atoms only:
//    gauche butane 3.11 A, syn-pentane (seeded g+g-, relaxed to dihedrals of -84 and 84 degrees)
//    3.23 A from C1 to C5, cyclohexane 2.92 A across the ring as a chair and 2.79 A as a twist-boat;
//  - with no contact floor, the closest such pair at the end of any recovery step in the sweep was
//    2.61 A apart (opening), and no step that brought one closer ended under 2.50 A: 566 steps there,
//    1736 more in 2-6 A pulls of pentane, hexane, 2-methylpentane, methylcyclohexane and butane, and
//    75 after drags of a carbon onto or past another three to five bonds away in pentane, hexane or
//    cyclohexane, where in every step the closest such pair moved apart. UFF's van der Waals term
//    pushes these pairs apart, so the floor is a backstop: it refused no step in any of these pulls;
//  - the same pulls of the sweep fail for every floor from 0 to 2.6 A; from 2.65 A diethyl ether (C-O
//    bonds, so shorter 1-4 contacts) loses pulls, and from 2.75 A butane does.
// 2.3 A sits below all of these and well above two atoms on top of each other (a C-C bond is 1.54 A).
// A pair closer than 2.8 A before the pull keeps the lower floor of its own distance less 0.5 A.
constexpr double kRecoveryContactFloorAngstroms = 2.3;

// True when a step from `before` to `after` folds the molecule against the shape before the pull:
// some two heavy atoms that share no bond end below their floor, and closer than they started the step.
// Each pair has its own floor, by how the two are bonded:
//  - bonded to the same atom (a 1-3 pair): their distance before the pull less
//    kRecoveryNonbondedMarginAngstroms;
//  - any other two: the smaller of that and kRecoveryContactFloorAngstroms.
// A pair that the pull itself already brought below its floor may stay below it while the step moves
// it apart, so a recovery can open a fold the drag frames made; no such step may make a fold or
// deepen one.
// A 1-3 pair is held to its distance, not to its angle. After a hard pull a recovery step often
// shortens a stretched bond faster than it opens the angle the drag closed, so the pair comes closer
// while its angle opens, and the step is refused. That keeps the settle of a pull of propyne's middle
// carbon refused (its end carbons from 1.61 to 1.43 A, the angle at the middle carbon from 28.5 to 64
// degrees, continuous drag), and refuses the same kind of step in pulls of isopropanol and butane:
// isopropanol's C1 and C3 from 1.98 to 1.41 A, the angle at C2 from 27.0 to 56.3 degrees (continuous
// drag of C3 along (1,-1,0)). Measured by the angle instead (the pair's distance at its bond lengths
// before the pull), every butane pull of the sweep relaxes, and every isopropanol pull but one whose
// settle the guard accepted before any recovery existed, but propyne's settle relaxes to a straight
// line.
// Hydrogens are left out because, held to the same rule, they refuse ordinary recoveries. Measured on
// native builds with smoke-engine3d-hard-pull.mjs, in its outward pulls of ethanol and ethylamine with
// every hydrogen drawn in (both drag modes):
//  - with hydrogens in, the settle of 44 of the 76 hard pulls was refused as a collapse, and the
//    molecule stayed stretched (bonds up to 1.87x relaxed), the failure this recovery exists to fix;
//  - with heavy atoms only, every one of the 60 steps that reached this check passed it, and every
//    settle relaxed. In 42 of those steps some hydrogen pair ends more than 0.5 A closer than before
//    the pull: 81 pairs of hydrogens on different atoms (0.50-1.32 A closer, still 1.96-3.52 A apart),
//    21 pairs of a heavy atom and a hydrogen (0.52-0.82 A closer, 1.45-2.92 A apart), and 29 pairs of
//    hydrogens on one atom, which the drag frames had already pressed together (0.49-1.51 A apart when
//    the step starts, 0.41-1.49 A after it; the original guard accepts such frames).
// The cost: a step let through by a recovery chance is not checked for a hydrogen coming down onto an
// atom it is not bonded to; only the hydrogen's own bond is checked, by the recovery's bond floor and
// by the guard's bond checks. A session that keeps its seed checks the settled shape for it
// (HeldStereo::contactBreak).
// It fails closed: shapes of different sizes, or a shape before the pull that cannot be measured
// (PrePullShape::usable), count as a fold, and so does a distance that is not a number, so a step is
// never let through on data that cannot be measured. One pass over the pairs, O(n^2), reading each
// pair's distance before the pull from that shape directly, and which atoms are heavy and bonded from
// the PrePullShape built once for the request.
bool foldsAgainstPrePullShape(
    const std::vector<Coordinate>& before,
    const std::vector<Coordinate>& after,
    const PrePullShape& prePull) {
  const std::vector<Coordinate>& prePullCoordinates = prePull.coordinates;
  const std::size_t atomCount = after.size();
  if (!prePull.usable || before.size() != atomCount || prePullCoordinates.size() != atomCount) {
    return true;
  }
  // How each atom j relates to the heavy atom i of the outer loop, marked from i's bonds before its
  // pairs are read and cleared after: bonded to i, bonded to an atom bonded to i (a 1-3 pair), or
  // neither. Marking and clearing cost the degrees of i's neighbours, O(n + bonds * degree) in all.
  constexpr unsigned char kFartherPair = 0;
  constexpr unsigned char kSharedNeighborPair = 1;
  constexpr unsigned char kBondedPair = 2;
  std::vector<unsigned char> pairClass(atomCount, kFartherPair);
  for (std::size_t i = 0; i < atomCount; ++i) {
    if (!prePull.heavy[i]) {
      continue;
    }
    for (const std::size_t neighbor : prePull.neighbors[i]) {
      for (const std::size_t second : prePull.neighbors[neighbor]) {
        if (second != i) {
          pairClass[second] = kSharedNeighborPair;
        }
      }
    }
    // Bonded wins over a shared neighbour (two atoms of a three-membered ring are both).
    for (const std::size_t neighbor : prePull.neighbors[i]) {
      pairClass[neighbor] = kBondedPair;
    }
    for (std::size_t j = i + 1; j < atomCount; ++j) {
      if (!prePull.heavy[j] || pairClass[j] == kBondedPair) {
        continue;
      }
      const double relativeFloor =
          coordinateDistance(prePullCoordinates[i], prePullCoordinates[j]) - kRecoveryNonbondedMarginAngstroms;
      const double floorDistance = pairClass[j] == kSharedNeighborPair
          ? relativeFloor
          : std::min(relativeFloor, kRecoveryContactFloorAngstroms);
      const double afterDistance = coordinateDistance(after[i], after[j]);
      // Negated comparisons, so a distance that is not a number counts as below the floor and closer.
      if (!(afterDistance >= floorDistance) && !(afterDistance >= coordinateDistance(before[i], before[j]))) {
        return true;
      }
    }
    for (const std::size_t neighbor : prePull.neighbors[i]) {
      pairClass[neighbor] = kFartherPair;
      for (const std::size_t second : prePull.neighbors[neighbor]) {
        pairClass[second] = kFartherPair;
      }
    }
  }
  return false;
}

// The radius of gyration a recovery step is measured against (collapseIsStretchRecovery): the shape
// before the pull, less the folds the drag frames have made among heavy atoms and the recovery has not
// yet undone. Each pair of heavy atoms counts at the shorter of its distance before the pull and its
// distance where the step starts. A pair that the pull pressed together therefore counts as close as
// it is now, and a pair that the pull stretched counts at its length before the pull. Every pair
// with a hydrogen counts at its distance before the pull. A radius of gyration squared is the sum of
// its pairs' squared distances over n^2, so this is sqrt(prePullRadius^2 - deficit / n^2), where the
// deficit is the sum, over the heavy pairs that start the step closer than before the pull, of how much
// their squared distance has dropped. The pre-pull pair sum is n^2 * prePullRadius^2, kept in the
// PrePullShape, so the loop reads only heavy pairs. With no heavy pair closer than before the pull, the
// deficit is 0 and this is prePullRadius exactly.
// Why: the drag frames are accepted by the guard as they always were, and a hard pull can fold the
// molecule while it stretches the bonds. The two atoms bonded to the pulled one trail behind it and
// close the angle between them. A recovery first brings the bonds back and opens such an angle more
// slowly, because a force field's angle term pushes weakly near 0 degrees. The molecule is therefore
// smaller than before the pull partway through a recovery, and measured against the whole pre-pull
// radius such a step was refused. Measured on native builds, 4 A pulls of the middle carbon of
// ethanol drawn without hydrogens (CCO), seeded as the app seeds it:
//  - pulled along +x (deterministic drag), the drag frames take C1-O3 from 2.38 A apart to 0.83 A
//    (C-C-O about 17 degrees). The first settle step brings the bonds from 2.83 and 2.84 A back to
//    1.46 and 1.35 A and opens C1-O3 to 1.53 A, but ends at radius 0.837 A, under 0.82 of the
//    pre-pull 1.049 A (0.860), because the angle is still about 66 degrees. Its 3-iteration retry
//    shrinks the bonds before the angle opens, so it takes C1-O3 from 0.83 to 0.77 A and the fold
//    check refuses it. The settle stopped there, C1 and O3 0.83 A apart. Two other directions failed
//    the same way (radius 0.859 and 0.856 A against 0.860; C1-O3 left 1.25 and 1.10 A apart). Here
//    the radius is 0.740 A, so the floor is 0.607 A, and the first step is let through; the settle
//    then ends with C1-O3 2.37 A apart;
//  - for isopropanol (CC(C)O) pulled at its middle carbon along +x (continuous drag), the drag frames
//    stretch the bonds to 2.17-2.92 A and fold C1-O4 and C3-O4 to 0.92 and 1.04 A apart, so the
//    molecule starts the step at radius 1.240 A, under the pre-pull 1.277 A, and no step counted as a
//    recovery. This radius is 0.879 A.
// The fold check (foldsAgainstPrePullShape) holds every pair of heavy atoms to its own floor.
// Lowering the radius floor for heavy pairs therefore lets through no step that brings two heavy atoms
// closer while they are below their floor. Hydrogens are outside the fold check, so for them this
// radius is the only check on the whole shape, and they earn no credit. With the credit for every
// pair, a sweep of 4 A pulls of methanol drawn with its hydrogens (CO, 26 directions, both drag modes)
// let through 27 steps that only the hydrogens' credit allowed, and none was needed: the settles all
// relax without them. One took the two hydrogens on the carbon from 0.536 A to 0.080 A apart. Later
// passes of the same settles part such hydrogens again: with the credit or without it, every settle of
// that sweep ends with any two atoms bonded to one atom at least 1.4 A apart, but for the two pulls
// whose drag frames press two hydrogens on the carbon to 0.10-0.13 A apart, which the guard accepted
// before any recovery existed and which end 0.01 A apart either way. So the outcome does not show the
// credit; leaving hydrogens out rests on the argument above.
// The credit is taken afresh from the shape each step starts from, so it shrinks as the recovery
// reopens what the pull folded. It fails closed: a shape before the pull that cannot be measured
// (PrePullShape::usable), or a distance that is not a number, earns no credit.
double prePullRadiusCreditingDragFolds(
    const std::vector<Coordinate>& before,
    const PrePullShape& prePull) {
  const std::vector<Coordinate>& prePullCoordinates = prePull.coordinates;
  const std::size_t atomCount = prePullCoordinates.size();
  if (!prePull.usable || before.size() != atomCount) {
    return prePull.radius;
  }
  double deficit = 0.0;
  for (std::size_t i = 0; i < atomCount; ++i) {
    if (!prePull.heavy[i]) {
      continue;
    }
    for (std::size_t j = i + 1; j < atomCount; ++j) {
      if (!prePull.heavy[j]) {
        continue;
      }
      const double prePullDistance = coordinateDistance(prePullCoordinates[i], prePullCoordinates[j]);
      const double startDistance = coordinateDistance(before[i], before[j]);
      if (startDistance < prePullDistance) {
        deficit += prePullDistance * prePullDistance - startDistance * startDistance;
      }
    }
  }
  if (!(deficit > 0.0)) {
    return prePull.radius;
  }
  const double count = static_cast<double>(atomCount);
  return std::sqrt(std::max(0.0, prePull.radius * prePull.radius - deficit / (count * count)));
}

// The collapse check measures a step against the shape the step started from. After a pull that shape
// is stretched: its bonds are longer than they were, so the molecule is larger than it was before the
// pull, and a step that brings the bonds back shrinks it faster than the check allows. Measured that
// way, every relaxation step after a hard pull of a small molecule (ethanol) is refused, and the
// molecule stays stretched. Such a step is a recovery, not a collapse, when all of these hold:
//  - prePull, the shape before the pull, is given;
//  - the step brings the bonds back: the bond stretch scale falls, no bond ends more stretched than the
//    most stretched bond started, and no bond ends shorter than its floor (kRecoveryMinBondCompression)
//    unless it started the step shorter and did not get shorter;
//  - the pre-pull radius, less the heavy-atom folds the drag frames made
//    (prePullRadiusCreditingDragFolds), is smaller than the radius the step started from, and the
//    molecule ends at least 0.82 of it: the collapse check's own margin, measured against the shape
//    before the pull instead of the stretched one;
//  - nothing folds: no two heavy atoms that share no bond end below their floor (two bonded to the
//    same atom: kRecoveryNonbondedMarginAngstroms closer than the same two were before the pull; any
//    other two: no closer than the smaller of that and kRecoveryContactFloorAngstroms), unless they
//    started the step below it and end no closer than they started (foldsAgainstPrePullShape).
// It fails closed: a shape before the pull of another size, or one that cannot be measured
// (PrePullShape::usable), is no recovery, and every comparison is written so that a value that is not
// a number refuses.
// The checks are ordered cheapest first; the last two are O(n^2). Only a step the collapse check
// refuses comes here, so none of this runs for a step the guard accepted before.
bool collapseIsStretchRecovery(
    const std::vector<Coordinate>& before,
    const std::vector<Coordinate>& after,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths,
    double beforeRadius,
    double afterRadius,
    const PrePullShape* prePull) {
  if (prePull == nullptr || !prePull->usable || prePull->coordinates.size() != after.size() ||
      before.size() != after.size()) {
    return false;
  }
  const std::vector<Coordinate>& prePullCoordinates = prePull->coordinates;
  if (!(bondStretchScale(after, bonds, restLengths) < bondStretchScale(before, bonds, restLengths))) {
    return false;
  }
  if (!(maxBondStretch(after, bonds, restLengths) <= maxBondStretch(before, bonds, restLengths))) {
    return false;
  }
  for (std::size_t bondIndex = 0; bondIndex < bonds.size(); ++bondIndex) {
    const Bond& bond = bonds[bondIndex];
    if (bond.from < 0 || bond.to < 0 ||
        static_cast<std::size_t>(bond.from) >= after.size() ||
        static_cast<std::size_t>(bond.to) >= after.size()) {
      continue;
    }
    const double seedLength = bondIndex < restLengths.size() ? restLengths[bondIndex] : 0.0;
    if (seedLength <= 0.001) {
      continue;
    }
    const std::size_t from = static_cast<std::size_t>(bond.from);
    const std::size_t to = static_cast<std::size_t>(bond.to);
    const double prePullLength = coordinateDistance(prePullCoordinates[from], prePullCoordinates[to]);
    const double floorLength = kRecoveryMinBondCompression * std::min(seedLength, prePullLength);
    const double afterLength = coordinateDistance(after[from], after[to]);
    if (!(afterLength >= floorLength) && !(afterLength >= coordinateDistance(before[from], before[to]))) {
      return false;
    }
  }
  const double prePullRadius = prePullRadiusCreditingDragFolds(before, *prePull);
  if (!(prePullRadius < beforeRadius) || !(afterRadius >= prePullRadius * 0.82)) {
    return false;
  }
  return !foldsAgainstPrePullShape(before, after, *prePull);
}

// prePull is the shape before the current pull, or null (the default). Only the collapse check reads
// it, and only to let a recovery from the pull through (collapseIsStretchRecovery); with null every
// check is measured against `before` alone, exactly as before prePull existed.
bool geometryChangeIsUnsafe(
    const std::vector<Coordinate>& before,
    const std::vector<Coordinate>& after,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths,
    const std::vector<bool>& mobileAtoms,
    std::string& reason,
    const PrePullShape* prePull = nullptr) {
  if (before.size() != after.size()) {
    reason = "Rejected UFF step because atom coordinates changed shape.";
    return true;
  }
  for (const Coordinate& coordinate : after) {
    if (!std::isfinite(coordinate.x) || !std::isfinite(coordinate.y) || !std::isfinite(coordinate.z)) {
      reason = "Rejected UFF step because it produced non-finite coordinates.";
      return true;
    }
  }

  const double beforeRadius = radiusOfGyration(before);
  const double afterRadius = radiusOfGyration(after);
  if (beforeRadius > 1.0 && afterRadius < beforeRadius * 0.82 &&
      !collapseIsStretchRecovery(before, after, bonds, restLengths, beforeRadius, afterRadius, prePull)) {
    reason = "Rejected UFF step because it collapsed the molecule too quickly.";
    return true;
  }

  const double maxAnchoredMove = maxAnchoredAtomMovement(before, after, mobileAtoms);
  if (maxAnchoredMove > 0.05) {
    reason = "Rejected UFF step because anchored atoms moved.";
    return true;
  }

  const double maxStretch = maxBondStretch(after, bonds, restLengths);
  const double beforeMaxStretch = maxBondStretch(before, bonds, restLengths);
  const double maxAllowedStretch = std::max(3.0, beforeMaxStretch * 1.08);
  if (maxStretch > maxAllowedStretch) {
    reason = "Rejected UFF step because a bond stretched too far.";
    return true;
  }

  const double minCompression = minBondCompression(after, bonds, restLengths);
  const double beforeMinCompression = minBondCompression(before, bonds, restLengths);
  const double minAllowedCompression = std::min(0.35, beforeMinCompression * 0.92);
  if (minCompression < minAllowedCompression) {
    reason = "Rejected UFF step because bonded atoms collapsed together.";
    return true;
  }

  return false;
}

// What one row of the table of held elements measures in a shape.
enum class Measure {
  // A center and three of its ligands: the volume the unit vectors to them span, signed by which way they
  // turn. About 0.77 for a tetrahedral face, 0 for a flat one.
  Turn,
  // A ligand, the two ends of a double bond, and a ligand of the other end: the cosine of the dihedral,
  // 1 on the same side and -1 across.
  Side,
  // The same four atoms about a twisted axis: the sine of the dihedral, whose sign is the axis' handedness.
  Twist,
  // A center and four of its ligands a, b, c, d: how much nearer a-b and c-d are to lying opposite each
  // other than a-c and b-d. 2 in a square, and 0 in a tetrahedron.
  Opposite
};

// One row: a measured value, the sign it must keep, and how large it must stay. The sign is the
// reference shape's (Holds); `parity` is the sign the row has where its element's is +1.
struct HeldRow {
  Measure measure;
  std::size_t atoms[5];
  double parity;
  double limit;
};

// A stereocenter, double bond, axis or ligand arrangement: rows that are held or not held as one.
struct HeldElement {
  const char* kind;                // as createSession's answer names it
  std::vector<std::size_t> atoms;  // the center, or the two ends
  std::vector<HeldRow> rows;
  // The rows share one sign, each with its own parity. Otherwise each has its own sign, and a row that is
  // near 0 in the reference shape is not held.
  bool sharesSign;
  // The element that says the same about a planar metal's ligands, held instead of this one; -1 for none.
  int instead;
  const char* refusal;
  // A double bond of a ring too small for it to be trans. A pull may carry a ligand of it through the wrong
  // side, so only the shape it ends on is judged.
  bool inSmallRing = false;
};

// The signs read from a reference shape. It goes with a shape: a shape that is put back brings its own.
struct Holds {
  struct State {
    std::vector<signed char> signs;  // a row's sign, 0 when it is not held; empty when the element is not
    std::vector<double> values;      // an arrangement's rows as the reference shape has them
  };
  std::vector<State> elements;
};

// The least volume of a stereocenter's face: the threshold of the app's own stereo check (minSignedVolume
// in apps/desktop/src/interaction/spin3dStereo.ts).
constexpr double kHeldTurnLimit = 0.06;
// The least of a dihedral's cosine or sine, 78 degrees from the wrong side, and of an arrangement.
constexpr double kHeldDihedralLimit = 0.2;
constexpr double kHeldOppositeLimit = 0.2;
// The least an arrangement's row must measure in the reference shape for its sign to mean something.
constexpr double kHeldArrangementEvidence = 0.5;
// A row of two opposite pairs measures at least kHeldSquareEvidence, and must have kHeldSquareShare of that
// in a shape that is to be kept. A ligand that has swung from 180 to 90 degrees off its opposite, where UFF is
// as content, leaves half.
constexpr double kHeldSquareEvidence = 1.7;
constexpr double kHeldSquareShare = 0.65;
// The largest ring in which a double bond can't be trans.
constexpr std::size_t kSmallRingAtoms = 7;
// A ligand whose direction is closer than this sine to the axis has no side.
constexpr double kHeldMinLigandSine = 0.1;

constexpr const char* kHydrogenContactRefusal = "Rejected UFF step because it left a hydrogen on another atom.";

// Both the stereo checks and the force field need the same neighbours and ring sizes.
struct BondTable {
  struct Ligand {
    std::size_t atom;
    int order;
    bool aromatic;
  };

  BondTable() = default;
  BondTable(std::size_t atomCount, const std::vector<Bond>& bonds) : ligands_(atomCount) {
    for (const Bond& bond : bonds) {
      if (bond.from < 0 || bond.to < 0 || bond.from == bond.to ||
          static_cast<std::size_t>(bond.from) >= atomCount ||
          static_cast<std::size_t>(bond.to) >= atomCount) {
        continue;
      }
      bonds_.push_back(bond);
      ligands_[static_cast<std::size_t>(bond.from)].push_back(
          {static_cast<std::size_t>(bond.to), bond.order, bond.aromatic});
      ligands_[static_cast<std::size_t>(bond.to)].push_back(
          {static_cast<std::size_t>(bond.from), bond.order, bond.aromatic});
    }
  }

  bool hasPiBond(std::size_t atom) const {
    return std::any_of(ligands_[atom].begin(), ligands_[atom].end(), [](const Ligand& ligand) {
      return ligand.order == 2 || ligand.aromatic;
    });
  }

  bool isInRing(std::size_t from, std::size_t to) const {
    const std::vector<int> reached = reachableExcludingBond(
        ligands_.size(), bonds_, static_cast<int>(to), static_cast<int>(from), static_cast<int>(to));
    return std::find(reached.begin(), reached.end(), static_cast<int>(from)) != reached.end();
  }

  bool isInSmallRing(std::size_t from, std::size_t to, std::size_t limit = kSmallRingAtoms) const {
    std::vector<std::size_t> shell = {from};
    std::vector<bool> seen(ligands_.size(), false);
    seen[from] = true;
    for (std::size_t atoms = 2; atoms <= limit; ++atoms) {
      std::vector<std::size_t> next;
      for (const std::size_t atom : shell) {
        for (const Ligand& ligand : ligands_[atom]) {
          if (seen[ligand.atom] || (atom == from && ligand.atom == to)) {
            continue;
          }
          if (ligand.atom == to) {
            return true;
          }
          seen[ligand.atom] = true;
          next.push_back(ligand.atom);
        }
      }
      shell = next;
    }
    return false;
  }

  std::vector<std::vector<Ligand>> ligands_;
  std::vector<Bond> bonds_;
};

// The table of what no step may change about a molecule: the handedness of its stereocenters and of its
// twisted axes, the side each double bond holds its ligands on, and which ligands of a metal or of a five-
// or six-coordinate center lie opposite each other. Which elements there are depends on the bonds alone;
// their signs are read from a reference shape. An element whose turning over gives the same molecule is
// not in it: two alike ligands that carry no stereo of their own make it so.
// An element is held only from a shape that shows it clearly, every row past its limit. One the seed shows
// badly (a center outside its ligands, a double bond turned by 81 degrees) is not held until a settled shape
// shows it clearly, as if the seed did not show it at all.
class HeldStereo : private BondTable {
public:
  HeldStereo() = default;

  HeldStereo(
      const std::vector<std::string>& elements,
      const std::vector<int>& formalCharges,
      const std::vector<int>& isotopes,
      const std::vector<Bond>& bonds)
      : BondTable(elements.size(), bonds), symbols_(elements), charges_(formalCharges) {
    const std::size_t atomCount = elements.size();
    classes_ = atomClasses(isotopes);
    canBeCenter_.assign(atomCount, false);
    for (std::size_t atom = 0; atom < atomCount; ++atom) {
      canBeCenter_[atom] = hasCenterLigands(atom) && !hasAlikeTerminalLigands(atom);
    }
    for (std::size_t atom = 0; atom < atomCount; ++atom) {
      addArrangement(atom);
      addCenter(atom);
    }
    for (std::size_t atom = 0; atom < atomCount; ++atom) {
      addDoubleBonds(atom);
    }
    for (const Bond& bond : bonds_) {
      addBiarylAxis(bond);
    }
  }

  // The signs the shape shows clearly. An element it does not show clearly is not held yet.
  Holds open(const std::vector<Coordinate>& shape) const {
    const bool flat = !flatShapeNormal(shape).isZero();
    Holds holds;
    holds.elements.resize(table_.size());
    for (std::size_t index = 0; index < table_.size(); ++index) {
      take(index, shape, flat, holds);
    }
    return holds;
  }

  // Holds what a settled shape is the first to show clearly. Only a settled one: on the way out of a flat
  // drawing, or of a distorted one, the signs still come and go.
  void adopt(const std::vector<Coordinate>& shape, Holds& holds) const {
    if (holds.elements.size() != table_.size()) {
      return;  // Holds made by another table; never index past them.
    }
    for (std::size_t index = 0; index < table_.size(); ++index) {
      if (holds.elements[index].signs.empty()) {
        take(index, shape, false, holds);
      }
    }
  }

  // Why `shape` breaks what is held, or an empty string when it keeps it. With `bySign` only the sign of each
  // row is judged: a shape part-way between two accepted ones may come nearer to flat than their limits.
  std::string broken(const Holds& holds, const std::vector<Coordinate>& shape, bool bySign = false) const {
    for (std::size_t index = 0; index < table_.size() && index < holds.elements.size(); ++index) {
      const HeldElement& element = table_[index];
      const Holds::State& state = holds.elements[index];
      if (!state.signs.empty() && !element.inSmallRing && !keepsRows(element, state, shape, bySign)) {
        return element.refusal;
      }
    }
    return "";
  }

  // Why the shape a pull or an optimization ends on can't be kept, though each step to it could: it leaves a
  // double bond of a small ring twisted, a ligand no longer opposite the one it was, or a hydrogen on another
  // atom.
  std::string unfit(
      const Holds& holds,
      const std::vector<Coordinate>& seed,
      const std::vector<Coordinate>& before,
      const std::vector<Coordinate>& after) const {
    for (std::size_t index = 0; index < table_.size() && index < holds.elements.size(); ++index) {
      const HeldElement& element = table_[index];
      const Holds::State& state = holds.elements[index];
      if (!state.signs.empty() && element.inSmallRing && !keepsRows(element, state, after)) {
        return element.refusal;
      }
      for (std::size_t row = 0; row < state.values.size(); ++row) {
        if (element.rows[row].measure == Measure::Opposite && std::fabs(state.values[row]) >= kHeldSquareEvidence &&
            !(measure(element.rows[row], after) / state.values[row] >= kHeldSquareShare)) {
          return element.refusal;
        }
      }
    }
    return contactBreak(seed, before, after);
  }

  // The elements that are not held, as JSON.
  std::string unheldJson(const Holds& holds, const std::vector<std::string>& atomIds) const {
    std::string json = "[";
    for (std::size_t index = 0; index < table_.size(); ++index) {
      const HeldElement& element = table_[index];
      if (!holds.elements[index].signs.empty() || (element.instead >= 0 && isHeld(holds, element.instead)) ||
          isHeldInstead(holds, index)) {
        continue;
      }
      json += std::string(json.size() > 1 ? "," : "") + "{\"kind\":\"" + element.kind + "\",\"atomIds\":[";
      for (std::size_t place = 0; place < element.atoms.size(); ++place) {
        json += std::string(place > 0 ? "," : "") + "\"" + jsonEscape(atomIds[element.atoms[place]]) + "\"";
      }
      json += "]}";
    }
    return json + "]";
  }

  // UFF has no term for the turn about a row of double bonds: left to it, an allene goes flat. These are
  // torsion restraints to the shape such an axis has (its two ends in one plane, or in planes at right
  // angles), as stiff as UFF's own term for a double bond, on the side the axis is held or already on.
  std::vector<Avogadro::Core::Constraint> cumuleneRestraints(
      const Holds& holds,
      const std::vector<Coordinate>& shape) const {
    std::vector<Avogadro::Core::Constraint> restraints;
    for (const std::size_t index : cumulenes_) {
      const HeldRow& row = table_[index].rows.front();
      const std::vector<signed char>& signs = holds.elements[index].signs;
      const bool positive = signs.empty() ? measure(row, shape) >= 0.0 : signs.front() > 0;
      const double degrees = row.measure == Measure::Twist ? (positive ? 90.0 : -90.0) : (positive ? 0.0 : 180.0);
      restraints.emplace_back(row.atoms[0], row.atoms[1], row.atoms[2], row.atoms[3], degrees);
      restraints.back().setK(kCumuleneStiffness);
    }
    return restraints;
  }

  // True when some hydrogen lies on an atom it is not bonded to, wherever the seed had it.
  bool hasHydrogenOnAtom(const std::vector<Coordinate>& shape) const {
    bool found = false;
    forEachHydrogenPair([&](std::size_t first, std::size_t second) {
      found = !(coordinateDistance(shape[first], shape[second]) >= kOverlapAngstroms);
      return !found;
    });
    return found;
  }

private:
  // kJ/(mol*rad^2), from the 1/2 V (1 - cos 2x) of a double bond in UFF, V = 163 kJ/mol.
  static constexpr double kCumuleneStiffness = 163.0;
  // Two hydrogens on one carbon are about 1.8 A apart, and those of water 1.5 A.
  static constexpr double kContactFloorAngstroms = 1.5;
  static constexpr double kContactShare = 0.9;
  static constexpr double kOverlapAngstroms = 1.0;

  // Why the settled shape leaves a hydrogen on an atom it is not bonded to, or an empty string. A pair must
  // stay kContactFloorAngstroms apart, or kContactShare of the larger distance it had in the seed and
  // before the pull or optimization when that is less; no pair is refused for moving apart.
  std::string contactBreak(
      const std::vector<Coordinate>& seed,
      const std::vector<Coordinate>& before,
      const std::vector<Coordinate>& after) const {
    std::string found;
    forEachHydrogenPair([&](std::size_t first, std::size_t second) {
      const double distance = coordinateDistance(after[first], after[second]);
      if (distance >= kContactFloorAngstroms) {
        return true;
      }
      const double started = coordinateDistance(before[first], before[second]);
      const double floor =
          std::min(kContactFloorAngstroms, kContactShare * std::max(started, coordinateDistance(seed[first], seed[second])));
      if (!(distance >= floor) && !(distance >= started)) {
        found = kHydrogenContactRefusal;
        return false;
      }
      return true;
    });
    return found;
  }

  // Calls visit(first, second) for each two atoms that share no bond, one a hydrogen, until it returns false.
  template <class Visit>
  void forEachHydrogenPair(Visit visit) const {
    std::vector<bool> bonded(symbols_.size(), false);
    for (std::size_t first = 0; first < symbols_.size(); ++first) {
      for (const Ligand& ligand : ligands_[first]) {
        bonded[ligand.atom] = true;
      }
      const bool hydrogen = isHydrogenElement(symbols_[first]);
      for (std::size_t second = first + 1; second < symbols_.size(); ++second) {
        if (!bonded[second] && (hydrogen || isHydrogenElement(symbols_[second])) && !visit(first, second)) {
          return;
        }
      }
      for (const Ligand& ligand : ligands_[first]) {
        bonded[ligand.atom] = false;
      }
    }
  }

  // ---- Building the table

  std::size_t addElement(
      const char* kind,
      const std::vector<std::size_t>& atoms,
      const std::vector<HeldRow>& rows,
      bool sharesSign,
      const char* refusal) {
    table_.push_back({kind, atoms, rows, sharesSign, -1, refusal, false});
    return table_.size() - 1;
  }

  // The faces of a center with three or four ligands. Signed so, the four of a tetrahedral atom agree.
  void addCenter(std::size_t atom) {
    const std::vector<Ligand>& own = ligands_[atom];
    if (!canBeCenter_[atom] || hasExchangeableLigands(atom, own)) {
      return;
    }
    std::vector<HeldRow> rows = {turnRow(atom, own[0].atom, own[1].atom, own[2].atom, 1.0)};
    if (own.size() == 4) {
      rows.push_back(turnRow(atom, own[0].atom, own[1].atom, own[3].atom, -1.0));
      rows.push_back(turnRow(atom, own[0].atom, own[2].atom, own[3].atom, 1.0));
      rows.push_back(turnRow(atom, own[1].atom, own[2].atom, own[3].atom, -1.0));
    }
    const std::size_t index = addElement(
        "stereocenter", {atom}, rows, true, "Rejected UFF step because it would invert or flatten a stereocenter.");
    if (index > 0 && table_[index - 1].atoms == table_[index].atoms) {
      table_[index].instead = static_cast<int>(index - 1);
    }
  }

  // Which ligands of a four-coordinate metal, or of any five- or six-coordinate atom, lie opposite each
  // other, and for five and six which way three of them turn.
  void addArrangement(std::size_t atom) {
    const std::vector<Ligand>& own = ligands_[atom];
    if (own.size() < (isMetal(symbols_[atom]) ? 4u : 5u) || own.size() > 6) {
      return;
    }
    std::vector<HeldRow> rows;
    const auto opposite = [&](const Ligand& a, const Ligand& b, const Ligand& c, const Ligand& d) {
      // a-b with c-d against a-c with b-d: the two differ by b and c, or a and d, changing places.
      if (!areExchangeable(atom, b, c) && !areExchangeable(atom, a, d)) {
        rows.push_back({Measure::Opposite, {atom, a.atom, b.atom, c.atom, d.atom}, 1.0, kHeldOppositeLimit});
      }
    };
    for (std::size_t a = 0; a < own.size(); ++a) {
      for (std::size_t b = a + 1; b < own.size(); ++b) {
        for (std::size_t c = b + 1; c < own.size(); ++c) {
          for (std::size_t d = c + 1; d < own.size(); ++d) {
            opposite(own[a], own[b], own[c], own[d]);
            opposite(own[a], own[b], own[d], own[c]);
            opposite(own[a], own[c], own[d], own[b]);
          }
          if (own.size() > 4) {
            rows.push_back(turnRow(atom, own[a].atom, own[b].atom, own[c].atom, 1.0));
          }
        }
      }
    }
    if (std::any_of(rows.begin(), rows.end(), [](const HeldRow& row) { return row.measure == Measure::Opposite; })) {
      addElement(
          "arrangement", {atom}, rows, false, "Rejected UFF step because it would change which ligands lie opposite each other.");
    }
  }

  // A double bond, or a row of them, seen from its end `atom` (each is added once, from the lower end). An
  // odd number holds the ligands of its ends in one plane, on the same side or across; an even number (an
  // allene) holds them in planes at right angles, which makes the axis handed.
  void addDoubleBonds(std::size_t atom) {
    if (isInsideCumulene(atom)) {
      return;
    }
    for (const Ligand& first : ligands_[atom]) {
      if (first.order != 2) {
        continue;
      }
      std::size_t previous = atom;
      std::size_t end = first.atom;
      std::size_t count = 1;
      while (isInsideCumulene(end) && count <= symbols_.size()) {
        const std::vector<Ligand>& through = ligands_[end];
        const std::size_t next = through[0].atom == previous ? through[1].atom : through[0].atom;
        previous = end;
        end = next;
        ++count;
      }
      if (end <= atom) {
        continue;
      }
      const std::vector<Ligand> near = otherLigands(atom, first.atom);
      const std::vector<Ligand> far = otherLigands(end, previous);
      // A nitrogen that ends an even row turns itself inside out, so it has no handedness.
      const bool even = count % 2 == 0;
      if (!hasSides(atom, near) || !hasSides(end, far) ||
          (even && (symbols_[atom] == "N" || symbols_[end] == "N"))) {
        continue;
      }
      const std::size_t index = addElement(
          even ? "axis" : "double-bond", {atom, end}, dihedralRows(even ? Measure::Twist : Measure::Side, atom, end, near, far),
          true,
          even ? "Rejected UFF step because it would turn an axis toward its other hand."
               : "Rejected UFF step because it would twist a double bond toward its other side.");
      table_[index].inSmallRing = count == 1 && isInSmallRing(atom, end);
      if (count > 1) {
        cumulenes_.push_back(index);
      }
    }
  }

  // The single bond between two aromatic rings, when three or four of the places beside it carry more than
  // a hydrogen: the rings cannot pass each other then, and the axis is handed.
  void addBiarylAxis(const Bond& bond) {
    const std::size_t from = static_cast<std::size_t>(bond.from);
    const std::size_t to = static_cast<std::size_t>(bond.to);
    if (bond.order != 1 || bond.aromatic || !isArylEnd(from, to) || !isArylEnd(to, from) || isInRing(from, to)) {
      return;
    }
    const std::vector<Ligand> near = otherLigands(from, to);
    const std::vector<Ligand> far = otherLigands(to, from);
    std::size_t crowded = 0;
    for (const auto& [end, places] : {std::make_pair(from, near), std::make_pair(to, far)}) {
      for (const Ligand& place : places) {
        const std::vector<Ligand> beyond = otherLigands(place.atom, end);
        crowded += std::count_if(beyond.begin(), beyond.end(), [&](const Ligand& ligand) {
          return !isHydrogenElement(symbols_[ligand.atom]);
        }) >= 2 ? 1 : 0;
      }
    }
    if (crowded >= 3) {
      addElement(
          "axis", {from, to}, dihedralRows(Measure::Twist, from, to, near, far), true,
          "Rejected UFF step because it would turn an axis toward its other hand.");
    }
  }

  static HeldRow turnRow(std::size_t center, std::size_t a, std::size_t b, std::size_t c, double parity) {
    return {Measure::Turn, {center, a, b, c, 0}, parity, kHeldTurnLimit};
  }

  // One row for each ligand of one end with each of the other. Two ligands of one end lie on opposite sides.
  static std::vector<HeldRow> dihedralRows(
      Measure measure, std::size_t from, std::size_t to, const std::vector<Ligand>& near, const std::vector<Ligand>& far) {
    std::vector<HeldRow> rows;
    for (std::size_t i = 0; i < near.size(); ++i) {
      for (std::size_t j = 0; j < far.size(); ++j) {
        rows.push_back({measure, {near[i].atom, from, to, far[j].atom, 0}, i == j ? 1.0 : -1.0, kHeldDihedralLimit});
      }
    }
    return rows;
  }

  std::vector<Ligand> otherLigands(std::size_t atom, std::size_t except) const {
    std::vector<Ligand> others;
    for (const Ligand& ligand : ligands_[atom]) {
      if (ligand.atom != except) {
        others.push_back(ligand);
      }
    }
    return others;
  }

  bool hasSides(std::size_t atom, const std::vector<Ligand>& others) const {
    return others.size() == 1 || (others.size() == 2 && !areExchangeable(atom, others[0], others[1]));
  }

  bool isInsideCumulene(std::size_t atom) const {
    const std::vector<Ligand>& own = ligands_[atom];
    return own.size() == 2 && own[0].order == 2 && own[1].order == 2;
  }

  // A flat ring atom bonded to `other` outside the ring: one with a double bond in the ring, or a nitrogen
  // between two such atoms.
  bool isArylEnd(std::size_t atom, std::size_t other) const {
    const std::vector<Ligand> places = otherLigands(atom, other);
    if (places.size() != 2 || !isInRing(atom, places[0].atom) || !isInRing(atom, places[1].atom)) {
      return false;
    }
    return hasPiBond(atom) || (symbols_[atom] == "N" && hasPiBond(places[0].atom) && hasPiBond(places[1].atom));
  }

  static bool isMetal(const std::string& symbol) {
    static const std::vector<std::string> others = {
        "H", "D", "T", "He", "B", "C", "N", "O", "F", "Ne", "Si", "P", "S", "Cl", "Ar",
        "Ge", "As", "Se", "Br", "Kr", "Sb", "Te", "I", "Xe", "At", "Rn"};
    return std::find(others.begin(), others.end(), symbol) == others.end() &&
        Avogadro::Core::Elements::atomicNumberFromSymbol(symbol) != Avogadro::InvalidElement;
  }

  // The metals UFF itself keeps square with four ligands. A flat drawing of any other says nothing about
  // which of its ligands lie opposite each other.
  static bool isSquarePlanarMetal(const std::string& symbol) {
    static const std::vector<std::string> metals = {"Ni", "Cu", "Rh", "Pd", "Ag", "Ir", "Pt", "Au"};
    return std::find(metals.begin(), metals.end(), symbol) != metals.end();
  }

  // A number per atom, equal for two atoms whose surroundings are alike as drawn (elements, charges,
  // isotopes and bond orders outward), found by refining each atom's class by its ligands' classes.
  std::vector<int> atomClasses(const std::vector<int>& isotopes) const {
    const std::size_t atomCount = ligands_.size();
    std::map<std::string, int> firstClasses;
    std::vector<int> classes(atomCount, 0);
    for (std::size_t atom = 0; atom < atomCount; ++atom) {
      // D and T are hydrogen by another spelling.
      const std::string& symbol = symbols_[atom];
      const int isotope = symbol == "D" ? 2 : symbol == "T" ? 3 : atom < isotopes.size() ? isotopes[atom] : 0;
      const std::string key = (isHydrogenElement(symbol) ? "H" : symbol) + "|" +
          std::to_string(atom < charges_.size() ? charges_[atom] : 0) + "|" + std::to_string(isotope);
      classes[atom] = firstClasses.emplace(key, static_cast<int>(firstClasses.size())).first->second;
    }
    std::size_t classCount = firstClasses.size();
    for (std::size_t round = 0; round < atomCount; ++round) {
      std::map<std::vector<int>, int> refined;
      std::vector<int> next(atomCount, 0);
      for (std::size_t atom = 0; atom < atomCount; ++atom) {
        std::vector<int> key;
        for (const Ligand& ligand : ligands_[atom]) {
          key.push_back(classes[ligand.atom] * 4 + ligand.order);
        }
        std::sort(key.begin(), key.end());
        key.push_back(classes[atom]);
        next[atom] = refined.emplace(key, static_cast<int>(refined.size())).first->second;
      }
      classes = next;
      if (refined.size() == classCount) {
        break;
      }
      classCount = refined.size();
    }
    return classes;
  }

  // Four ligands, or three on an atom that keeps its pyramid: a carbon, silicon or germanium with one
  // hydrogen undrawn, or a sulfur, selenium, tellurium, phosphorus, arsenic or antimony. A
  // three-coordinate nitrogen or oxygen turns itself inside out, and a carbocation is flat.
  bool hasCenterLigands(std::size_t atom) const {
    const std::string& element = symbols_[atom];
    const std::vector<Ligand>& own = ligands_[atom];
    if (own.size() == 4) {
      return true;
    }
    if (own.size() != 3) {
      return false;
    }
    if (element == "C" || element == "Si" || element == "Ge") {
      return !(atom < charges_.size() && charges_[atom] > 0) &&
          std::all_of(own.begin(), own.end(), [](const Ligand& ligand) { return ligand.order == 1 && !ligand.aromatic; });
    }
    return element == "S" || element == "Se" || element == "Te" || element == "P" || element == "As" ||
        element == "Sb";
  }

  bool areAlike(const Ligand& first, const Ligand& second) const {
    return first.order == second.order && classes_[first.atom] == classes_[second.atom];
  }

  bool hasAlikeTerminalLigands(std::size_t atom) const {
    const std::vector<Ligand>& own = ligands_[atom];
    for (std::size_t i = 0; i < own.size(); ++i) {
      for (std::size_t j = i + 1; j < own.size(); ++j) {
        if (ligands_[own[i].atom].size() == 1 && ligands_[own[j].atom].size() == 1 && areAlike(own[i], own[j])) {
          return true;
        }
      }
    }
    return false;
  }

  // True when two ligands of the atom are alike, neither leads back to it through a ring, and their
  // branches hold no center or acyclic double bond of their own: changing their places gives the same
  // molecule.
  bool areExchangeable(std::size_t atom, const Ligand& first, const Ligand& second) const {
    return areAlike(first, second) && isPlainBranch(atom, first.atom);
  }

  bool hasExchangeableLigands(std::size_t atom, const std::vector<Ligand>& own) const {
    for (std::size_t i = 0; i < own.size(); ++i) {
      for (std::size_t j = i + 1; j < own.size(); ++j) {
        if (areExchangeable(atom, own[i], own[j])) {
          return true;
        }
      }
    }
    return false;
  }

  bool isPlainBranch(std::size_t atom, std::size_t ligand) const {
    const std::vector<int> branch = reachableExcludingBond(
        ligands_.size(), bonds_, static_cast<int>(ligand), static_cast<int>(atom), static_cast<int>(ligand));
    for (const int index : branch) {
      const std::size_t member = static_cast<std::size_t>(index);
      if (member == atom || canBeCenter_[member]) {
        return false;
      }
      for (const Ligand& next : ligands_[member]) {
        if (next.order == 2 && ligands_[member].size() > 1 && ligands_[next.atom].size() > 1 &&
            !isInRing(member, next.atom)) {
          return false;
        }
      }
    }
    return true;
  }

  // ---- Reading a shape

  static Eigen::Vector3d ray(const std::vector<Coordinate>& shape, std::size_t from, std::size_t to) {
    return Eigen::Vector3d(shape[to].x - shape[from].x, shape[to].y - shape[from].y, shape[to].z - shape[from].z)
        .normalized();
  }

  static double measure(const HeldRow& row, const std::vector<Coordinate>& shape) {
    const std::size_t* atoms = row.atoms;
    if (row.measure == Measure::Turn) {
      return ray(shape, atoms[0], atoms[1])
          .cross(ray(shape, atoms[0], atoms[2]))
          .dot(ray(shape, atoms[0], atoms[3]));
    }
    if (row.measure == Measure::Opposite) {
      const Eigen::Vector3d a = ray(shape, atoms[0], atoms[1]);
      const Eigen::Vector3d b = ray(shape, atoms[0], atoms[2]);
      const Eigen::Vector3d c = ray(shape, atoms[0], atoms[3]);
      const Eigen::Vector3d d = ray(shape, atoms[0], atoms[4]);
      return a.dot(c) + b.dot(d) - a.dot(b) - c.dot(d);
    }
    // 0 when a ligand lies along the axis, where the dihedral says nothing.
    const Eigen::Vector3d axis = ray(shape, atoms[1], atoms[2]);
    const Eigen::Vector3d first = ray(shape, atoms[1], atoms[0]);
    const Eigen::Vector3d second = ray(shape, atoms[2], atoms[3]);
    const Eigen::Vector3d firstOff = first - axis * first.dot(axis);
    const Eigen::Vector3d secondOff = second - axis * second.dot(axis);
    if (!(firstOff.norm() > kHeldMinLigandSine) || !(secondOff.norm() > kHeldMinLigandSine)) {
      return 0.0;
    }
    const Eigen::Vector3d from = firstOff.normalized();
    const Eigen::Vector3d to = secondOff.normalized();
    return row.measure == Measure::Side ? from.dot(to) : axis.dot(from.cross(to));
  }

  // True when every held row of the element is past its limit, or `bySign` on its side of 0.
  static bool keepsRows(
      const HeldElement& element, const Holds::State& state, const std::vector<Coordinate>& shape, bool bySign = false) {
    for (std::size_t row = 0; row < element.rows.size(); ++row) {
      if (state.signs[row] != 0 &&
          !(state.signs[row] * measure(element.rows[row], shape) > (bySign ? 0.0 : element.rows[row].limit))) {
        return false;
      }
    }
    return true;
  }

  static bool isHeld(const Holds& holds, int index) {
    return !holds.elements[static_cast<std::size_t>(index)].signs.empty();
  }

  // True when the element that stands in for this one is held.
  bool isHeldInstead(const Holds& holds, std::size_t index) const {
    return index + 1 < table_.size() && table_[index + 1].instead == static_cast<int>(index) &&
        isHeld(holds, static_cast<int>(index + 1));
  }

  // Holds the element by the signs `shape` gives it, when it shows them clearly.
  void take(std::size_t index, const std::vector<Coordinate>& shape, bool flat, Holds& holds) const {
    const HeldElement& element = table_[index];
    Holds::State& state = holds.elements[index];
    if ((element.instead >= 0 && isHeld(holds, element.instead)) || isHeldInstead(holds, index)) {
      return;
    }
    Holds::State read;
    if (element.sharesSign) {
      const HeldRow& first = element.rows.front();
      const double sense = first.parity * measure(first, shape) > 0.0 ? 1.0 : -1.0;
      for (const HeldRow& row : element.rows) {
        read.signs.push_back(row.parity * sense > 0.0 ? 1 : -1);
      }
      if (keepsRows(element, read, shape)) {
        state = read;
      }
      return;
    }
    const std::size_t center = element.atoms.front();
    if (flat && ligands_[center].size() == 4 && !isSquarePlanarMetal(symbols_[center])) {
      return;
    }
    bool shown = false;
    const bool handed = isHandedArrangement(element, shape);
    for (const HeldRow& row : element.rows) {
      const double value = measure(row, shape);
      const bool held = std::fabs(value) >= kHeldArrangementEvidence && (row.measure == Measure::Opposite || handed);
      shown = shown || (held && row.measure == Measure::Opposite);
      read.signs.push_back(!held ? 0 : value > 0.0 ? 1 : -1);
      read.values.push_back(value);
    }
    if (shown) {
      state = read;
    }
  }

  // False when two alike ligands could change places to give the arrangement's mirror image.
  bool isHandedArrangement(const HeldElement& element, const std::vector<Coordinate>& shape) const {
    const std::size_t center = element.atoms.front();
    const std::vector<Ligand>& own = ligands_[center];
    for (std::size_t i = 0; i < own.size(); ++i) {
      for (std::size_t j = i + 1; j < own.size(); ++j) {
        if (!areExchangeable(center, own[i], own[j])) {
          continue;
        }
        std::vector<Coordinate> exchanged = shape;
        std::swap(exchanged[own[i].atom], exchanged[own[j].atom]);
        if (std::all_of(element.rows.begin(), element.rows.end(), [&](const HeldRow& row) {
              const double value = measure(row, shape);
              return row.measure != Measure::Turn || std::fabs(value) < kHeldArrangementEvidence ||
                  value * measure(row, exchanged) < 0.0;
            })) {
          return false;
        }
      }
    }
    return true;
  }

  std::vector<std::string> symbols_;
  std::vector<int> charges_;
  std::vector<int> classes_;
  std::vector<bool> canBeCenter_;
  std::vector<HeldElement> table_;
  // The elements of table_ that span more than one double bond.
  std::vector<std::size_t> cumulenes_;
};

bool hasMobileAtoms(const std::vector<bool>& mobileAtoms) {
  for (const bool mobile : mobileAtoms) {
    if (mobile) {
      return true;
    }
  }
  return false;
}

std::vector<bool> allAtomsMobile(std::size_t atomCount) {
  return std::vector<bool>(atomCount, true);
}

std::vector<bool> allAtomsMobileExcept(std::size_t atomCount, int frozenAtomIndex) {
  std::vector<bool> mobileAtoms(atomCount, true);
  if (frozenAtomIndex >= 0 && static_cast<std::size_t>(frozenAtomIndex) < atomCount) {
    mobileAtoms[static_cast<std::size_t>(frozenAtomIndex)] = false;
  }
  return mobileAtoms;
}

std::vector<bool> localDragMobileAtoms(
    std::size_t atomCount,
    const std::vector<Bond>& bonds,
    int draggedIndex,
    int maxGraphDistance,
    bool includeDraggedAtom) {
  if (draggedIndex < 0 || static_cast<std::size_t>(draggedIndex) >= atomCount) {
    return allAtomsMobile(atomCount);
  }
  if (atomCount <= 12) {
    return includeDraggedAtom ? allAtomsMobile(atomCount) : allAtomsMobileExcept(atomCount, draggedIndex);
  }

  const std::vector<int> distances = graphDistances(atomCount, bonds, draggedIndex);
  std::vector<bool> mobileAtoms(atomCount, false);
  std::size_t mobileCount = 0;
  for (std::size_t index = 0; index < atomCount; ++index) {
    if (static_cast<int>(index) == draggedIndex) {
      mobileAtoms[index] = includeDraggedAtom;
      if (includeDraggedAtom) {
        ++mobileCount;
      }
      continue;
    }
    if (distances[index] != std::numeric_limits<int>::max() &&
        distances[index] <= maxGraphDistance) {
      mobileAtoms[index] = true;
      ++mobileCount;
    }
  }

  const std::size_t fixedCount = atomCount > mobileCount
      ? atomCount - mobileCount
      : 0;
  if (mobileCount < 2 || fixedCount < 3) {
    return includeDraggedAtom ? allAtomsMobile(atomCount) : allAtomsMobileExcept(atomCount, draggedIndex);
  }
  return mobileAtoms;
}

// riders (null, the default, for none) are atoms that go with the dragged one, so they do not hold it back.
void clampDraggedAtomToBondReach(
    std::vector<Coordinate>& coordinates,
    const std::vector<Bond>& bonds,
    const std::vector<double>& restLengths,
    int draggedIndex,
    std::size_t passes,
    double stretchMultiplier,
    double minimumMaxLength,
    const std::vector<int>* riders = nullptr) {
  if (draggedIndex < 0 || static_cast<std::size_t>(draggedIndex) >= coordinates.size()) {
    return;
  }

  Coordinate& dragged = coordinates[static_cast<std::size_t>(draggedIndex)];
  for (std::size_t pass = 0; pass < passes; ++pass) {
    for (std::size_t bondIndex = 0; bondIndex < bonds.size(); ++bondIndex) {
      const Bond& bond = bonds[bondIndex];
      if (bond.from != draggedIndex && bond.to != draggedIndex) {
        continue;
      }

      const int neighborIndex = bond.from == draggedIndex ? bond.to : bond.from;
      if (neighborIndex < 0 || static_cast<std::size_t>(neighborIndex) >= coordinates.size()) {
        continue;
      }
      if (riders != nullptr && std::find(riders->begin(), riders->end(), neighborIndex) != riders->end()) {
        continue;
      }

      const Coordinate& neighbor = coordinates[static_cast<std::size_t>(neighborIndex)];
      const double dx = dragged.x - neighbor.x;
      const double dy = dragged.y - neighbor.y;
      const double dz = dragged.z - neighbor.z;
      const double currentLength = std::sqrt(dx * dx + dy * dy + dz * dz);
      if (currentLength <= 0.001) {
        continue;
      }

      const double restLength = bondIndex < restLengths.size() ? restLengths[bondIndex] : 1.45;
      const double maxLength = std::max(minimumMaxLength, restLength * stretchMultiplier);
      if (currentLength <= maxLength) {
        continue;
      }

      const double scale = maxLength / currentLength;
      dragged.x = neighbor.x + dx * scale;
      dragged.y = neighbor.y + dy * scale;
      dragged.z = neighbor.z + dz * scale;
    }
  }
}

// Dev/benchmark instrumentation. Off by default so the product pays nothing: timing lines are
// written to the diagnostics stream (takeDiagnostics; never mixed into the protocol lines) only
// when CHEMDRAFT_ENGINE3D_TIMING is set, and the headless smoke sets it. CHEMDRAFT_ENGINE3D_NO_REUSE forces a force-field rebuild per
// optimize (the pre-reuse behavior) so the two can be A/B timed.
//
// `defaultWhenUnset` lets a flag ship ON as the product default while keeping an explicit
// `=0`/`=false` debug escape hatch: continuous drag uses this so the buttery elastic path is
// the default without a UI toggle, and setting the var to 0 falls back to legacy per-frame
// cold-reset for debugging/benchmarking.
bool engine3dEnvFlagEnabled(const char* name, bool defaultWhenUnset = false) {
  const char* value = std::getenv(name);
  if (value == nullptr) {
    return defaultWhenUnset;
  }
  const std::string flag(value);
  return !(flag.empty() || flag == "0" || flag == "false" || flag == "FALSE");
}

void emitEngine3dTiming(
    std::ostream& diagnostics,
    bool enabled,
    const std::string& phase,
    double elapsedMs,
    std::size_t atomCount,
    const std::string& extra = "") {
  if (!enabled) {
    return;
  }
  std::ostringstream out;
  out << "[engine3d-timing] phase=" << phase
      << " ms=" << std::fixed << std::setprecision(3) << elapsedMs
      << " atoms=" << atomCount;
  if (!extra.empty()) {
    out << " " << extra;
  }
  diagnostics << out.str() << std::endl;
}

// Keep planar atoms in three- and four-membered rings flat, including
// boron, for which UFF has no out-of-plane term. Keep trivalent cations flat too.
// Move UFF's small-angle wall, meant for 120 degrees, to the ring's own angle.
// Hold the bonds of a four- to six-coordinate zinc at measured lengths; UFF makes them 0.1 to 0.2 A too short.
// These terms depend only on the graph, so they count in every step and every energy report.
class SessionUFF final : public Avogadro::Calc::UFF {
public:
  SessionUFF(
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds,
      const std::vector<int>& charges) {
    const BondTable table(elements.size(), bonds);
    for (std::size_t atom = 0; atom < elements.size(); ++atom) {
      const auto& own = table.ligands_[atom];
      const int charge = atom < charges.size() ? charges[atom] : 0;
      const bool carbon = elements[atom] == "C" && charge >= 0;
      const bool boron = elements[atom] == "B";
      if (own.size() != 3 || !(boron || carbon || (elements[atom] == "N" && charge > 0))) {
        continue;
      }
      if (boron || table.hasPiBond(atom)) {
        if (std::none_of(own.begin(), own.end(), [&](const auto& ligand) {
              return table.isInSmallRing(atom, ligand.atom, 4);
            })) {
          continue;
        }
      } else {
        if (!carbon || charge <= 0 || std::any_of(own.begin(), own.end(), [](const auto& ligand) {
              return ligand.order == 3;
            })) {
          continue;
        }
        for (const auto& ligand : own) {
          const auto k = ligand.atom;
          if ((elements[k] == "C" || elements[k] == "N") && table.ligands_[k].size() <= 3 &&
              table.hasPiBond(k) && table.isInRing(atom, k)) {
            addRingTwist(table, atom, k);
          }
        }
      }
      terms_.push_back({{{atom, own[0].atom}, {atom, own[1].atom}, {atom, own[2].atom}}, kInversion});
      // At 150 degrees UFF barely resists sliding the outside bond sideways.
      // A fused ring can require unequal angles, so leave its bonds free.
      for (int i = 0; i < 3; ++i) {
        const auto a = own[(i + 1) % 3].atom, b = own[(i + 2) % 3].atom;
        const auto& adjacent = table.ligands_[a];
        if (std::any_of(adjacent.begin(), adjacent.end(), [b](const auto& l) { return l.atom == b; }) &&
            !table.isInRing(atom, own[i].atom)) {
          terms_.push_back({{{atom, own[i].atom}, {atom, a}, {atom, b}}, kStraight, true});
        }
      }
    }
    baseTermCount_ = terms_.size();
    for (std::size_t atom = 0; atom < elements.size(); ++atom) {
      const auto& own = table.ligands_[atom];
      if (elements[atom] != "Zn" || own.size() < 4 || own.size() > 6) {
        continue;
      }
      for (const auto& ligand : own) {
        const int row = zincLigandRow(table, elements, ligand.atom);
        const double length = row < 0 ? 0.0 : kZincLengths[row][own.size() - 4];
        if (length > 0.0) {
          zincBonds_.push_back({atom, ligand.atom, length, length});
        }
      }
    }
  }

  void setMolecule(Avogadro::Core::Molecule* molecule) override {
    UFF::setMolecule(molecule);
    terms_.resize(baseTermCount_);
    walls_.clear();
    zinc_.clear();
    if (!molecule) {
      return;
    }
    placeZincBonds(*molecule);
    const auto& graph = molecule->graph();
    for (std::size_t j = 0; j < molecule->atomCount(); ++j) {
      const auto own = graph.neighbors(j);
      if (own.size() != 3) {
        continue;
      }
      const auto label = atomTypeLabel(j);
      if (label.size() < 3 || (label[2] != '2' && label[2] != 'R')) {
        continue;
      }
      // UFF stores theta0 as a float and round-trips it through degrees.
      const auto param = std::find_if(std::begin(uffparams), std::end(uffparams),
                                      [&](const auto& p) { return p.label == label; });
      if (param == std::end(uffparams)) {
        continue;
      }
      const double theta0 = param->theta0 * Avogadro::DEG_TO_RAD * Avogadro::RAD_TO_DEG;
      bool inTriangle = false, inSquare = false;
      for (int a = 0; a < 3; ++a) {
        const auto i = own[a], k = own[(a + 1) % 3];
        const bool triangle = graph.containsEdge(i, k);
        if (!triangle) {
          const auto adjacent = graph.neighbors(i);
          if (std::none_of(adjacent.begin(), adjacent.end(), [&](auto n) {
                return n != j && graph.containsEdge(n, k);
              })) {
            continue;
          }
        }
        inTriangle |= triangle;
        inSquare |= !triangle;
        walls_.push_back({i, j, k, theta0 * Avogadro::DEG_TO_RAD, triangle});
      }
      if (inSquare && !inTriangle && label == "N_R" && molecule->formalCharge(j) == 0) {
        terms_.push_back({{{j, own[0]}, {j, own[1]}, {j, own[2]}}, kLactam});
      }
    }
  }

  double value(const Eigen::VectorXd& x) override {
    return evaluate(x, nullptr);
  }

  double evaluate(const Eigen::VectorXd& x, Eigen::VectorXd* gradient) override {
    double energy = UFF::evaluate(x, gradient);
    if ((terms_.empty() && walls_.empty() && zinc_.empty()) || !m_molecule ||
        x.size() != static_cast<Eigen::Index>(3 * m_molecule->atomCount())) {
      return energy;
    }
    for (const auto& wall : walls_) {
      // UFF's exponential prevents collapse. Move its onset to the ring angle.
      // Match angleEvaluate's arithmetic exactly, even the image reconstruction:
      // the wall we subtract can be billions of times larger than the one we add.
      using Avogadro::Vector3;
      const Vector3 vj = x.segment<3>(3 * wall.j);
      const Vector3 vi = vj + (x.segment<3>(3 * wall.i) - vj);
      const Vector3 vk = vj + (x.segment<3>(3 * wall.k) - vj);
      const Vector3 ij = vi - vj, kj = vk - vj;
      const double r1 = ij.norm(), r2 = kj.norm();
      const double theta = r1 > 1e-6 && r2 > 1e-6
          ? std::acos(std::clamp(ij.dot(kj) / (r1 * r2), -1.0, 1.0)) : 0.0;
      const auto repulsion = [](double angle, double origin) {
        return std::exp(-20.0 * (angle - origin + 0.25));
      };
      const double origin = (wall.triangle ? 60.0 : 90.0) * Avogadro::DEG_TO_RAD;
      energy -= repulsion(theta, wall.theta0) * Avogadro::KCAL_TO_KJ;
      energy += repulsion(theta, origin) * Avogadro::KCAL_TO_KJ;
      if (!wall.triangle && r1 >= 1e-3 && r2 >= 1e-3) {
        // The periodic angle term still opens one pair of opposite corners.
        const Vector3 a = ij / r1, b = kj / r2;
        const double cosine = a.dot(b);
        energy += kSquare * cosine * cosine;
        if (gradient) {
          const Vector3 gi = (2 * kSquare * cosine / r1) * (b - cosine * a);
          const Vector3 gk = (2 * kSquare * cosine / r2) * (a - cosine * b);
          gradient->segment<3>(3 * wall.i) += gi;
          gradient->segment<3>(3 * wall.j) -= gi + gk;
          gradient->segment<3>(3 * wall.k) += gk;
        }
      }
      if (gradient) {
        Vector3 gi, gj, gk;
        const double angle = Avogadro::Calc::angleGradient(vi, vj, vk, gi, gj, gk, 1e-14);
        if (angle > 0.1) {
          const double slope = 20.0 * (repulsion(angle, wall.theta0) - repulsion(angle, origin));
          gradient->segment<3>(3 * wall.i) += (slope * gi) * Avogadro::KCAL_TO_KJ;
          gradient->segment<3>(3 * wall.j) += (slope * gj) * Avogadro::KCAL_TO_KJ;
          gradient->segment<3>(3 * wall.k) += (slope * gk) * Avogadro::KCAL_TO_KJ;
        }
      }
    }
    for (const Term& term : terms_) {
      Avogadro::Vector3 u[3];
      double length[3];
      for (int i = 0; i < 3; ++i) {
        const auto& bond = term.bonds[i];
        u[i] = x.segment<3>(3 * bond.to) - x.segment<3>(3 * bond.from);
        length[i] = u[i].norm();
      }
      if (length[0] < 1e-3 || length[1] < 1e-3 || length[2] < 1e-3) {
        continue;
      }
      for (int i = 0; i < 3; ++i) {
        u[i] /= length[i];
      }
      // Squaring the triple product treats the three ligands alike. Along a chain
      // it gives sin²(phi) times both sin²(bond angle), fading smoothly at a straight bond.
      const double t = term.bisect ? u[0].dot(u[1] - u[2]) : u[0].dot(u[1].cross(u[2]));
      energy += term.scale * t * t;
      if (gradient) {
        for (int i = 0; i < 3; ++i) {
          // Project dt/du perpendicular to the bond.
          Avogadro::Vector3 derivative;
          if (term.bisect) {
            if (i == 0) {
              derivative = u[1] - u[2];
            } else {
              derivative = i == 1 ? u[0] : -u[0];
            }
          } else {
            derivative = u[(i + 1) % 3].cross(u[(i + 2) % 3]);
          }
          const double along = term.bisect ? derivative.dot(u[i]) : t;
          const Avogadro::Vector3 g = (2 * term.scale * t / length[i]) * (derivative - along * u[i]);
          gradient->segment<3>(3 * term.bonds[i].from) -= g;
          gradient->segment<3>(3 * term.bonds[i].to) += g;
        }
      }
    }
    for (const ZincBond& bond : zinc_) {
      const Avogadro::Vector3 d = x.segment<3>(3 * bond.ligand) - x.segment<3>(3 * bond.zinc);
      const double r = d.norm();
      energy += kZinc * (r - bond.r0) * (r - bond.r0);
      if (gradient && r >= 1e-3) {
        const Avogadro::Vector3 g = (2 * kZinc * (r - bond.r0) / r) * d;
        gradient->segment<3>(3 * bond.ligand) += g;
        gradient->segment<3>(3 * bond.zinc) -= g;
      }
    }
    if (gradient) {
      // Apply the session's zero/one mask again. Frozen atoms still count in the energy.
      cleanGradients(*gradient);
    }
    return energy;
  }

  // Marks every atom that one of these terms or walls acts on.
  void markTermAtoms(std::vector<bool>& marks) const {
    const auto mark = [&](std::size_t atom) {
      if (atom < marks.size()) {
        marks[atom] = true;
      }
    };
    for (const Term& term : terms_) {
      for (const auto& bond : term.bonds) {
        mark(bond.from);
        mark(bond.to);
      }
    }
    for (const Wall& wall : walls_) {
      mark(wall.i);
      mark(wall.j);
      mark(wall.k);
    }
  }

private:
  // Dihydroxy squaraine oxygens settle within 0.019 A of the plane on most starts, 0.042 A at worst.
  static constexpr double kInversion = 1000.0;
  // N-methyl beta-lactam's nitrogen goes from 0.35 A out of its ligands' plane
  // to 0 A, penam's from 0.44 A to 0.37 A (about 0.40 A in crystals).
  static constexpr double kLactam = 100.0;
  // Cyclopropene's outside angles go from 175 and 124 degrees to 151 and 148.
  static constexpr double kStraight = 500.0;
  // The beta-lactam ring angle at the carbonyl carbon drops from 102 degrees to 95.
  static constexpr double kSquare = 1500.0;
  // Stiffness of the zinc bond terms, in kJ/mol/A^2, added to UFF's own.
  static constexpr double kZinc = 1500.0;

  // Medians of zinc sites in open crystal structures, in A, at four, five and six ligands. 0: no term.
  enum ZincLigand { kZincO, kZincBridgingO, kZincPiN, kZincLinearN, kZincOtherN, kZincCl, kZincS, kZincI };
  static constexpr double kZincLengths[][3] = {
      {1.96, 2.03, 2.08},  // O bound to one zinc
      {2.00, 2.04, 2.16},  // O bound to two or more zincs
      {2.03, 2.08, 2.15},  // N with a double or aromatic bond, or two other neighbors of which one has a pi bond
      {2.00, 2.03, 0.0},   // N with a triple bond, or one other neighbor and a double bond: nitrile, azide, NCS
      {2.13, 2.20, 2.20},  // N with three other neighbors: ammonia, amine
      {2.25, 2.26, 0.0},   // Cl
      {2.29, 0.0, 0.0},    // S
      {2.55, 0.0, 0.0},    // I
  };

  // The row of kZincLengths for a ligand of zinc, or -1 for a ligand without one.
  static int zincLigandRow(const BondTable& table, const std::vector<std::string>& elements, std::size_t ligand) {
    const std::string& element = elements[ligand];
    if (element == "Cl") {
      return kZincCl;
    }
    if (element == "S") {
      return kZincS;
    }
    if (element == "I") {
      return kZincI;
    }
    int zincs = 0, others = 0;
    bool pi = false, doubleBond = false, tripleBond = false, piNeighbor = false;
    for (const auto& next : table.ligands_[ligand]) {
      if (elements[next.atom] == "Zn") {
        ++zincs;
        continue;
      }
      ++others;
      piNeighbor |= table.hasPiBond(next.atom);
      pi |= next.order == 2 || next.aromatic;
      doubleBond |= next.order == 2;
      tripleBond |= next.order == 3;
    }
    if (element == "O") {
      return zincs > 1 ? kZincBridgingO : kZincO;
    }
    if (element == "N") {
      if (tripleBond || (others == 1 && doubleBond)) {
        return kZincLinearN;
      }
      if (pi || (others == 2 && piNeighbor)) {
        return kZincPiN;
      }
      return others == 3 ? kZincOtherN : -1;
    }
    return -1;
  }

  // UFF's own bond term pulls each zinc bond inward. Place r0 so that the sum of that term and this one
  // has its minimum at the measured length, with UFF's pull for the atom types of this molecule.
  void placeZincBonds(const Avogadro::Core::Molecule& molecule) {
    if (zincBonds_.empty()) {
      return;
    }
    const std::size_t atomCount = molecule.atomCount();
    Eigen::VectorXd at = Eigen::VectorXd::Zero(3 * atomCount);
    Eigen::VectorXd slope(at.size());
    for (ZincBond bond : zincBonds_) {
      if (bond.zinc >= atomCount || bond.ligand >= atomCount) {
        continue;
      }
      // Every other atom sits on the zinc, and UFF gives a bond shorter than 1e-3 A no gradient,
      // so the zinc's gradient is that of this bond alone.
      at[3 * bond.ligand] = bond.length;
      slope.setZero();
      bondGradient(at, slope);
      at[3 * bond.ligand] = 0.0;
      const double pull = -slope[3 * bond.zinc] * Avogadro::KCAL_TO_KJ;
      bond.r0 = bond.length + pull / (2 * kZinc);
      zinc_.push_back(bond);
    }
  }

  struct Term {
    struct { std::size_t from, to; } bonds[3];
    double scale;
    bool bisect = false;
  };
  std::vector<Term> terms_;
  std::size_t baseTermCount_;
  struct Wall {
    std::size_t i, j, k;
    double theta0;
    bool triangle;
  };
  std::vector<Wall> walls_;
  struct ZincBond {
    std::size_t zinc, ligand;
    double length, r0;
  };
  // The zinc bonds of the graph, and those of the current molecule with r0 placed.
  std::vector<ZincBond> zincBonds_;
  std::vector<ZincBond> zinc_;

  // Inversion alone leaves tropylium in a boat. Share UFF's twofold sp2 barrier
  // (Uj = 2 for C and N, bond order 1.5) among the torsions of this ring bond.
  // At 120 degrees the two squared sines contribute 9/16, so compensate by 16/9.
  void addRingTwist(const BondTable& table, std::size_t j, std::size_t k) {
    const double barrier = 5 * 2 * (1 + 4.18 * std::log(1.5)) * Avogadro::KCAL_TO_KJ;
    const std::size_t start = terms_.size();
    for (const auto& i : table.ligands_[j]) {
      for (const auto& l : table.ligands_[k]) {
        if (i.atom != k && l.atom != j && i.atom != l.atom) {
          terms_.push_back({{{i.atom, j}, {j, k}, {k, l.atom}}, 0.0});
        }
      }
    }
    for (std::size_t index = start; index < terms_.size(); ++index) {
      terms_[index].scale = barrier * (16.0 / 9.0) / (terms_.size() - start);
    }
  }
};

class AvogadroMechanics {
public:
  bool usesAvogadro() const {
    return true;
  }

  // When disabled, every optimize rebuilds the molecule + force field (pre-reuse behavior).
  // Used only by the benchmark toggle; the product leaves reuse on.
  void setForceFieldReuseEnabled(bool enabled) {
    m_reuseForceField = enabled;
  }

  void reset() {
    m_state = Avogadro::Calc::OptimizerState{};
    m_optimizerCold = true;
    // A new session means new topology; drop the cached molecule + force field so the next
    // optimize rebuilds them (see prepareForceField).
    m_uff.reset();
    m_molecule.reset();
    m_forceFieldReady = false;
    m_forceFieldAtomCount = 0;
    m_iterationsRun = 0;
    m_restraints.clear();
    m_lastReport = notRunForceFieldReport();
  }

  // Torsion restraints for the calls to come (HeldStereo::cumuleneRestraints). They act on a step that
  // may move all four of their atoms. Reports include the flat terms and omit these cumulene restraints.
  void setRestraints(std::vector<Avogadro::Core::Constraint> restraints) {
    m_restraints = std::move(restraints);
  }

  void resetOptimizer() {
    m_state = Avogadro::Calc::OptimizerState{};
    m_optimizerCold = true;
  }

  // The optimizer's state, to go back to after optimizing on from it.
  struct OptimizerMemory {
    Avogadro::Calc::OptimizerState state;
    bool cold = true;
  };
  OptimizerMemory optimizerMemory() const {
    return {m_state, m_optimizerCold};
  }
  void restoreOptimizer(const OptimizerMemory& memory) {
    m_state = memory.state;
    m_optimizerCold = memory.cold;
  }

  // True from a reset until optimize next runs the optimizer. A step taken then carries no momentum
  // or history from earlier steps: it depends on the shape it starts from and the atoms it may move,
  // and on one thing the force field keeps between steps, UFF's van der Waals pair list. avogadrolibs
  // rebuilds that list (checking every tenth evaluation, once an atom has moved 2 A since the last
  // build) with every pair of atoms closer than 10 A, so two cold steps from the same shape can differ
  // only through a pair of atoms about 10 A or more apart.
  bool optimizerIsCold() const {
    return m_optimizerCold;
  }

  // Puts back the report of an earlier optimize as the last one, after a later optimize whose result
  // was thrown away (optimizeWithGeometryGuard's refused retry).
  void restoreLastReport(const ForceFieldReport& report) {
    m_lastReport = report;
  }

  const ForceFieldReport& lastReport() const {
    return m_lastReport;
  }

  // SessionUFF::markTermAtoms. Marks nothing before the first optimize builds the force field.
  void markFlatTermAtoms(std::vector<bool>& marks) const {
    if (m_uff) {
      static_cast<const SessionUFF&>(*m_uff).markTermAtoms(marks);
    }
  }

  // Every iteration run since reset(), those of a step that was thrown away included.
  std::size_t iterationsRun() const {
    return m_iterationsRun;
  }
  // What the last optimize's optimizer reports: whether it can lower the energy no further, the energy it
  // minimizes, and the largest force on an atom, where it stopped.
  bool stalled() const {
    return m_state.stopReason == Avogadro::Calc::OptimizerStopReason::Stalled;
  }
  double energy() const {
    return m_state.energy;
  }
  double largestForce() const {
    return largestAtomForce(m_state.gradient);
  }

  // The energy of a shape, moving nothing, and the largest force on an atom (kJ/(mol*Angstrom)) in
  // `force`. The report's status is "not-run"; one that is not ok says why there is no energy.
  ForceFieldReport evaluate(
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds,
      const std::vector<int>& formalCharges,
      const std::vector<Coordinate>& coordinates,
      double& force) {
    force = std::numeric_limits<double>::quiet_NaN();
    if (!readyForceField(elements, bonds, formalCharges, coordinates)) {
      return m_lastReport;
    }
    const Eigen::VectorXd positions = positionsOf(coordinates);
    m_uff->setMask(Eigen::VectorXd::Ones(positions.size()));
    applyRestraints(m_uff->mask());
    Eigen::VectorXd gradient(positions.size());
    const double energy = m_uff->evaluate(positions, &gradient);
    force = largestAtomForce(gradient);
    m_lastReport = energyReport("not-run", withoutRestraints(energy, positions));
    return m_lastReport;
  }

  ForceFieldReport optimize(
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds,
      const std::vector<int>& formalCharges,
      std::vector<Coordinate>& coordinates,
      int frozenAtomIndex,
      std::size_t chunkIterations,
      const std::vector<bool>* mobileAtoms = nullptr) {
    if (!readyForceField(elements, bonds, formalCharges, coordinates)) {
      return m_lastReport;
    }
    Eigen::VectorXd positions = positionsOf(coordinates);

    Eigen::VectorXd mask = Eigen::VectorXd::Ones(positions.size());
    if (mobileAtoms != nullptr && mobileAtoms->size() == coordinates.size()) {
      mask.setZero();
      for (std::size_t index = 0; index < coordinates.size(); ++index) {
        if ((*mobileAtoms)[index]) {
          mask[static_cast<Eigen::Index>(index * 3)] = 1.0;
          mask[static_cast<Eigen::Index>(index * 3 + 1)] = 1.0;
          mask[static_cast<Eigen::Index>(index * 3 + 2)] = 1.0;
        }
      }
    }
    if (frozenAtomIndex >= 0 && static_cast<std::size_t>(frozenAtomIndex) < coordinates.size()) {
      mask[static_cast<Eigen::Index>(frozenAtomIndex * 3)] = 0.0;
      mask[static_cast<Eigen::Index>(frozenAtomIndex * 3 + 1)] = 0.0;
      mask[static_cast<Eigen::Index>(frozenAtomIndex * 3 + 2)] = 0.0;
    }
    m_uff->setMask(mask);
    applyRestraints(mask);

    Avogadro::Calc::OptimizationOptions options;
    options.algorithm = Avogadro::Calc::OptimizationAlgorithm::Hybrid;
    options.chunkIterations = std::max<std::size_t>(1, chunkIterations);
    options.fire.maxMove = 0.18;
    options.lbfgs.maxStep = 0.18;

    const bool optimized = Avogadro::Calc::optimizeSteps(*m_uff, positions, options, &m_state);
    m_optimizerCold = false;
    m_iterationsRun += optimized ? m_state.iterationsRun : 0;
    if (!optimized || !positions.allFinite()) {
      m_lastReport = {
          true,
          false,
          "UFF",
          "failed",
          std::numeric_limits<double>::quiet_NaN(),
          "UFF optimization failed for the current molecule."};
      resetOptimizer();
      return m_lastReport;
    }

    for (std::size_t index = 0; index < coordinates.size(); ++index) {
      coordinates[index].x = positions[static_cast<Eigen::Index>(index * 3)];
      coordinates[index].y = positions[static_cast<Eigen::Index>(index * 3 + 1)];
      coordinates[index].z = positions[static_cast<Eigen::Index>(index * 3 + 2)];
    }

    double energy = m_state.energy;
    if (!std::isfinite(energy)) {
      energy = m_uff->evaluate(positions, nullptr);
    }
    energy = withoutRestraints(energy, positions);
    m_lastReport = energyReport(std::isfinite(energy) ? "running" : "optimized", energy);
    return m_lastReport;
  }

private:
  // Avogadro adds a restraint's force to a frozen atom too, so one that reaches any is left out.
  void applyRestraints(const Eigen::VectorXd& mask) {
    std::vector<Avogadro::Core::Constraint> acting;
    for (const Avogadro::Core::Constraint& restraint : m_restraints) {
      const auto free = [&](Avogadro::Index atom) { return mask[static_cast<Eigen::Index>(atom * 3)] != 0.0; };
      if (free(restraint.aIndex()) && free(restraint.bIndex()) && free(restraint.cIndex()) && free(restraint.dIndex())) {
        acting.push_back(restraint);
      }
    }
    if (!acting.empty() || m_restrained) {
      m_uff->setConstraints(acting);
    }
    m_restrained = !acting.empty();
  }

  double withoutRestraints(double energy, const Eigen::VectorXd& positions) {
    return m_restrained ? energy - m_uff->constraintEnergies(positions) : energy;
  }

  static ForceFieldReport energyReport(const std::string& status, double energy) {
    if (std::isfinite(energy) && std::fabs(energy) > 1.0e6) {
      return {
          true,
          true,
          "UFF",
          status,
          std::numeric_limits<double>::quiet_NaN(),
          "UFF energy exceeded the display range during constrained local relaxation."};
    }
    return {true, true, "UFF", status, energy, ""};
  }

  static Eigen::VectorXd positionsOf(const std::vector<Coordinate>& coordinates) {
    Eigen::VectorXd positions(static_cast<Eigen::Index>(coordinates.size() * 3));
    for (std::size_t index = 0; index < coordinates.size(); ++index) {
      positions[static_cast<Eigen::Index>(index * 3)] = coordinates[index].x;
      positions[static_cast<Eigen::Index>(index * 3 + 1)] = coordinates[index].y;
      positions[static_cast<Eigen::Index>(index * 3 + 2)] = coordinates[index].z;
    }
    return positions;
  }

  static double largestAtomForce(const Eigen::VectorXd& gradient) {
    double largest = gradient.size() == 0 ? std::numeric_limits<double>::quiet_NaN() : 0.0;
    for (Eigen::Index index = 0; index + 3 <= gradient.size(); index += 3) {
      largest = std::max(largest, gradient.segment<3>(index).norm());
    }
    return gradient.allFinite() ? largest : std::numeric_limits<double>::quiet_NaN();
  }

  // Builds the molecule + UFF force field once per session and reuses it. Parameter derivation
  // (atom types, bonds/angles/torsions) depends only on topology, not geometry, so a later call only
  // refreshes the molecule's coordinates. Returns false, with m_lastReport saying why, when there is
  // no force field for the molecule.
  bool readyForceField(
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds,
      const std::vector<int>& formalCharges,
      const std::vector<Coordinate>& coordinates) {
    if (coordinates.size() < 2) {
      m_lastReport = {
          true,
          false,
          "UFF",
          "skipped",
          std::numeric_limits<double>::quiet_NaN(),
          "UFF requires at least two atoms."};
      return false;
    }
    if (!m_forceFieldReady || !m_reuseForceField || m_forceFieldAtomCount != coordinates.size()) {
      return prepareForceField(elements, bonds, formalCharges, coordinates);
    }
    refreshMoleculeCoordinates(coordinates);
    return true;
  }

  // Build the reusable molecule + UFF force field for the current topology. Returns false and
  // sets m_lastReport (leaving the cache empty) when an element is unsupported.
  bool prepareForceField(
      const std::vector<std::string>& elements,
      const std::vector<Bond>& bonds,
      const std::vector<int>& formalCharges,
      const std::vector<Coordinate>& coordinates) {
    m_uff.reset();
    m_molecule.reset();
    m_forceFieldReady = false;
    m_forceFieldAtomCount = 0;

    auto molecule = std::make_unique<Avogadro::Core::Molecule>();
    std::string unsupportedElement;
    for (std::size_t index = 0; index < coordinates.size(); ++index) {
      const std::string element = index < elements.size() ? elements[index] : "C";
      const unsigned char atomicNumber = Avogadro::Core::Elements::atomicNumberFromSymbol(element);
      if (atomicNumber == Avogadro::InvalidElement || atomicNumber == 0) {
        unsupportedElement = element;
        break;
      }
      molecule->addAtom(
          atomicNumber,
          Avogadro::Vector3(
              coordinates[index].x,
              coordinates[index].y,
              coordinates[index].z));
      if (index < formalCharges.size() && formalCharges[index] != 0) {
        const int charge = std::max(-8, std::min(8, formalCharges[index]));
        molecule->setFormalCharge(static_cast<Avogadro::Index>(index), static_cast<signed char>(charge));
      }
    }

    if (!unsupportedElement.empty()) {
      m_lastReport = {
          true,
          false,
          "UFF",
          "unsupported-element",
          std::numeric_limits<double>::quiet_NaN(),
          "UFF optimization skipped unsupported element: " + unsupportedElement};
      resetOptimizer();
      return false;
    }

    for (const Bond& bond : bonds) {
      if (bond.from < 0 || bond.to < 0 ||
          static_cast<std::size_t>(bond.from) >= coordinates.size() ||
          static_cast<std::size_t>(bond.to) >= coordinates.size()) {
        continue;
      }
      molecule->addBond(
          static_cast<Avogadro::Index>(bond.from),
          static_cast<Avogadro::Index>(bond.to),
          static_cast<unsigned char>(std::max(1, std::min(3, bond.order))));
    }

    auto uff = std::make_unique<SessionUFF>(elements, bonds, formalCharges);
    // setMolecule stores a raw pointer to the molecule; moving the unique_ptr afterwards keeps
    // the same heap object (and therefore that pointer) valid.
    uff->setMolecule(molecule.get());
    m_molecule = std::move(molecule);
    m_uff = std::move(uff);
    m_forceFieldAtomCount = coordinates.size();
    m_forceFieldReady = true;
    return true;
  }

  // Sync the cached molecule's atom positions to the current geometry. The optimizer works on
  // the position vector, but this keeps the molecule the UFF references consistent with it.
  void refreshMoleculeCoordinates(const std::vector<Coordinate>& coordinates) {
    if (!m_molecule) {
      return;
    }
    const std::size_t count = std::min(coordinates.size(), static_cast<std::size_t>(m_molecule->atomCount()));
    for (std::size_t index = 0; index < count; ++index) {
      m_molecule->setAtomPosition3d(
          static_cast<Avogadro::Index>(index),
          Avogadro::Vector3(
              coordinates[index].x,
              coordinates[index].y,
              coordinates[index].z));
    }
  }

  Avogadro::Calc::OptimizerState m_state;
  bool m_optimizerCold = true;
  std::unique_ptr<Avogadro::Core::Molecule> m_molecule;
  std::unique_ptr<Avogadro::Calc::UFF> m_uff;
  bool m_forceFieldReady = false;
  bool m_reuseForceField = true;
  std::size_t m_forceFieldAtomCount = 0;
  std::size_t m_iterationsRun = 0;
  std::vector<Avogadro::Core::Constraint> m_restraints;
  // m_uff has restraints set.
  bool m_restrained = false;
  ForceFieldReport m_lastReport = notRunForceFieldReport();
};

// One optimizer step under the geometry guard. A refused step is undone and the optimizer reset, so
// the next step starts cold from the same shape.
// prePull, the shape before the current pull (null, the default, for none), gives a step that starts
// cold, and only such a step, two more chances before it is refused: the collapse check may accept its
// shrink as a recovery from the pull (collapseIsStretchRecovery), and, refused anyway, it is tried once
// more from the same shape with max(1, chunkIterations / 4) iterations (3 for a settle pass's 12, 1 for
// a drag frame's 3; with 1 iteration there is nothing shorter to retry). The retry must pass the same
// guard and must not fold the molecule against the pre-pull shape (foldsAgainstPrePullShape): a
// shorter step can pass the collapse check where the full one did not and still bring two atoms
// together, as it does in a deterministic pull of propyne's middle carbon, deepening the fold the
// earlier frames made. Neither chance touches a step the guard accepts, and with no prePull the step is
// judged exactly as before.
// A step refused with those chances spent sets *refusalRepeats: its next pass would start cold again,
// from the same shape, with the same atoms free, and be refused the same way (optimizeMobileAtoms).
// After a refused retry the mechanics' last report is put back to the first refused step's, the one it
// holds when there is no retry, so a caller that reads it (the annealed settle takes its energy as the
// baseline its trials must beat) sees the step the guard judged, not the retry's shorter one.
ForceFieldReport optimizeWithGeometryGuard(
    AvogadroMechanics& mechanics,
    const std::vector<std::string>& elements,
    const std::vector<Bond>& bonds,
    const std::vector<int>& formalCharges,
    std::vector<Coordinate>& coordinates,
    const std::vector<double>& restLengths,
    int frozenAtomIndex,
    std::size_t chunkIterations,
    const std::vector<bool>& mobileAtoms,
    const PrePullShape* prePull = nullptr,
    bool* refusalRepeats = nullptr) {
  const std::vector<Coordinate> before = coordinates;
  const PrePullShape* stepPrePull = mechanics.optimizerIsCold() ? prePull : nullptr;
  ForceFieldReport report = mechanics.optimize(
      elements,
      bonds,
      formalCharges,
      coordinates,
      frozenAtomIndex,
      chunkIterations,
      &mobileAtoms);
  if (!report.ok) {
    return report;
  }

  std::string reason;
  if (!geometryChangeIsUnsafe(before, coordinates, bonds, restLengths, mobileAtoms, reason, stepPrePull)) {
    return report;
  }
  coordinates = before;
  mechanics.resetOptimizer();

  if (stepPrePull != nullptr) {
    // One retry, cold, from the same shape: fewer iterations move each atom less (the optimizer caps
    // every iteration's move), so the retry cannot overshoot as far as the refused step did.
    if (chunkIterations > 1) {
      const std::size_t retryIterations = std::max<std::size_t>(1, chunkIterations / 4);
      const ForceFieldReport retry = mechanics.optimize(
          elements,
          bonds,
          formalCharges,
          coordinates,
          frozenAtomIndex,
          retryIterations,
          &mobileAtoms);
      std::string retryReason;
      if (retry.ok &&
          !geometryChangeIsUnsafe(before, coordinates, bonds, restLengths, mobileAtoms, retryReason, stepPrePull) &&
          !foldsAgainstPrePullShape(before, coordinates, *stepPrePull)) {
        return retry;
      }
      coordinates = before;
      mechanics.resetOptimizer();
      mechanics.restoreLastReport(report);
    }
    if (refusalRepeats != nullptr) {
      *refusalRepeats = true;
    }
  }

  report.status = "guarded";
  report.warning = reason;
  return report;
}

// Up to maxPasses guarded steps. It stops early when a step fails, or when a step is refused with its
// recovery chances spent (refusalRepeats). Every pass after that would start cold from the same shape,
// with the same atoms free and the same pre-pull shape, and repeat that step and its retry, so stopping
// leaves the coordinates (the shape the step started from), the optimizer (reset) and the refusal (its
// status and reason) as running them does. A repeated pass can differ from the first only through UFF's
// van der Waals pair list (AvogadroMechanics::optimizerIsCold), so only for a molecule with atoms about
// 10 A or more apart, and then in the energy reported with the refusal, which is the energy of the
// discarded step: in a refused settle of octa-2,4,6-triyne the eighth pass reports 2817.755949 kJ/mol
// where the first, and so stopping, reports 2817.755835. Such a pass could in principle also come out
// on the other side of a guard threshold; stopping removes that dependence on the pair list's timing.
// A step refused without a pre-pull shape (the annealed settle's, and any warm step) does not stop
// the loop, as before.
ForceFieldReport optimizeMobileAtoms(
    AvogadroMechanics& mechanics,
    const std::vector<std::string>& elements,
    const std::vector<Bond>& bonds,
    const std::vector<int>& formalCharges,
    std::vector<Coordinate>& coordinates,
    const std::vector<double>& restLengths,
    int frozenAtomIndex,
    const std::vector<bool>& mobileAtoms,
    std::size_t maxPasses,
    std::size_t chunkIterations,
    const PrePullShape* prePull = nullptr) {
  ForceFieldReport report = mechanics.lastReport();
  if (!mechanics.usesAvogadro() || !hasMobileAtoms(mobileAtoms)) {
    return report;
  }
  for (std::size_t pass = 0; pass < maxPasses; ++pass) {
    bool refusalRepeats = false;
    report = optimizeWithGeometryGuard(
        mechanics,
        elements,
        bonds,
        formalCharges,
        coordinates,
        restLengths,
        frozenAtomIndex,
        chunkIterations,
        mobileAtoms,
        prePull,
        &refusalRepeats);
    if (!report.ok || refusalRepeats) {
      break;
    }
  }
  return report;
}

// ---- Annealed settle v0 (env-gated, endDrag-only) ---------------------------
// A rotatable-bond rotor: an acyclic single bond whose smaller, fully-mobile side can be
// rotated about the bond axis to explore torsions during the endDrag settle. Rotation only
// moves `movers`; the two axis atoms stay put.
struct Rotor {
  int axisFrom;
  int axisTo;
  std::vector<int> movers;
};

// Enumerate local rotatable bonds: single, acyclic, non-terminal, whose smaller side is fully
// inside the mobile shell and no larger than `maxSideAtoms`.
std::vector<Rotor> rotatableBondsForMobileShell(
    std::size_t atomCount,
    const std::vector<Bond>& bonds,
    const std::vector<bool>& mobileAtoms,
    std::size_t maxSideAtoms) {
  std::vector<Rotor> rotors;
  for (const Bond& bond : bonds) {
    if (bond.order != 1) {
      continue; // single bonds only (skip double/triple/aromatic order)
    }
    const int a = bond.from;
    const int b = bond.to;
    if (a == b || a < 0 || b < 0 ||
        static_cast<std::size_t>(a) >= atomCount ||
        static_cast<std::size_t>(b) >= atomCount) {
      continue;
    }
    const std::vector<int> bSide = reachableExcludingBond(atomCount, bonds, b, a, b);
    std::vector<char> inBSide(atomCount, 0);
    bool inRing = false;
    for (const int idx : bSide) {
      if (idx == a) {
        inRing = true; // b reaches a without the bond => ring bond, not rotatable
        break;
      }
      inBSide[static_cast<std::size_t>(idx)] = 1;
    }
    if (inRing) {
      continue;
    }
    std::vector<int> bMovers; // b-side minus the axis atom b
    for (const int idx : bSide) {
      if (idx != b) {
        bMovers.push_back(idx);
      }
    }
    std::vector<int> aMovers; // complement minus the axis atom a
    for (std::size_t idx = 0; idx < atomCount; ++idx) {
      if (!inBSide[idx] && static_cast<int>(idx) != a) {
        aMovers.push_back(static_cast<int>(idx));
      }
    }
    // Rotate the smaller side: more local, cheaper, less disruptive.
    const std::vector<int>& movers = (bMovers.size() <= aMovers.size()) ? bMovers : aMovers;
    if (movers.empty() || movers.size() > maxSideAtoms) {
      continue; // terminal (e.g. X-H) or too large to be a local rotor
    }
    bool allMobile = true;
    for (const int idx : movers) {
      if (static_cast<std::size_t>(idx) >= mobileAtoms.size() || !mobileAtoms[static_cast<std::size_t>(idx)]) {
        allMobile = false;
        break;
      }
    }
    if (!allMobile) {
      continue; // rotation must perturb only mobile-shell atoms
    }
    rotors.push_back(Rotor{a, b, movers});
  }
  return rotors;
}

void rotatePointAboutAxis(
    Coordinate& point,
    const Coordinate& axisPoint,
    const Coordinate& axisDir, // normalized
    double angleRad) {
  const double vx = point.x - axisPoint.x;
  const double vy = point.y - axisPoint.y;
  const double vz = point.z - axisPoint.z;
  const double c = std::cos(angleRad);
  const double s = std::sin(angleRad);
  const double dot = vx * axisDir.x + vy * axisDir.y + vz * axisDir.z;
  // Rodrigues rotation: v*cos + (d x v)*sin + d*(d.v)*(1-cos)
  const double crossX = axisDir.y * vz - axisDir.z * vy;
  const double crossY = axisDir.z * vx - axisDir.x * vz;
  const double crossZ = axisDir.x * vy - axisDir.y * vx;
  point.x = axisPoint.x + vx * c + crossX * s + axisDir.x * dot * (1.0 - c);
  point.y = axisPoint.y + vy * c + crossY * s + axisDir.y * dot * (1.0 - c);
  point.z = axisPoint.z + vz * c + crossZ * s + axisDir.z * dot * (1.0 - c);
}

void rotateRotorSide(std::vector<Coordinate>& coordinates, const Rotor& rotor, double angleRad) {
  const std::size_t from = static_cast<std::size_t>(rotor.axisFrom);
  const std::size_t to = static_cast<std::size_t>(rotor.axisTo);
  if (from >= coordinates.size() || to >= coordinates.size()) {
    return;
  }
  Coordinate axisDir{
      coordinates[to].x - coordinates[from].x,
      coordinates[to].y - coordinates[from].y,
      coordinates[to].z - coordinates[from].z};
  const double length = std::sqrt(axisDir.x * axisDir.x + axisDir.y * axisDir.y + axisDir.z * axisDir.z);
  if (length < 1e-6) {
    return;
  }
  axisDir.x /= length;
  axisDir.y /= length;
  axisDir.z /= length;
  for (const int idx : rotor.movers) {
    if (idx < 0 || static_cast<std::size_t>(idx) >= coordinates.size()) {
      continue;
    }
    rotatePointAboutAxis(coordinates[static_cast<std::size_t>(idx)], coordinates[from], axisDir, angleRad);
  }
}

// Torsion-trial refinement layered on top of the deterministic settle: perturb each local
// rotor by a fixed set of angles, locally relax, and keep the lowest-energy candidate that
// passes the same geometry guard. Deterministic (no RNG); endDrag budget is bounded.
ForceFieldReport annealedSettle(
    AvogadroMechanics& mechanics,
    const std::vector<std::string>& elements,
    const std::vector<Bond>& bonds,
    const std::vector<int>& formalCharges,
    std::vector<Coordinate>& coordinates,
    const std::vector<double>& restLengths,
    const std::vector<Coordinate>& reference,
    int draggedAtomIndex,
    const std::vector<bool>& mobileAtoms,
    std::size_t& trialsRun) {
  ForceFieldReport bestReport = mechanics.lastReport();
  trialsRun = 0;
  if (!mechanics.usesAvogadro() || !hasMobileAtoms(mobileAtoms)) {
    return bestReport;
  }

  std::vector<Coordinate> best = coordinates;
  double bestEnergy = bestReport.energy;

  const std::size_t maxSideAtoms = 10;
  const std::vector<Rotor> rotors =
      rotatableBondsForMobileShell(coordinates.size(), bonds, mobileAtoms, maxSideAtoms);

  // Deterministic torsion offsets: +120, -120, +180 degrees.
  const double angles[] = {2.0943951023931953, -2.0943951023931953, 3.141592653589793};
  const std::size_t maxTrials = 12; // total budget across all rotors

  const Coordinate settledDragged =
      (draggedAtomIndex >= 0 && static_cast<std::size_t>(draggedAtomIndex) < best.size())
          ? best[static_cast<std::size_t>(draggedAtomIndex)]
          : Coordinate{0.0, 0.0, 0.0};

  for (const Rotor& rotor : rotors) {
    if (trialsRun >= maxTrials) {
      break;
    }
    for (const double angle : angles) {
      if (trialsRun >= maxTrials) {
        break;
      }
      std::vector<Coordinate> trial = best; // perturb from the current best
      rotateRotorSide(trial, rotor, angle);
      mechanics.resetOptimizer();
      ForceFieldReport report = optimizeMobileAtoms(
          mechanics, elements, bonds, formalCharges, trial, restLengths, -1, mobileAtoms, 4, 12);
      ++trialsRun;
      if (!report.ok || !allCoordinatesFinite(trial)) {
        continue;
      }
      std::string reason;
      if (geometryChangeIsUnsafe(reference, trial, bonds, restLengths, mobileAtoms, reason)) {
        continue;
      }
      // Reject candidates that fling the just-placed dragged atom away from the deterministic
      // settle position.
      if (draggedAtomIndex >= 0 &&
          coordinateDistance(trial[static_cast<std::size_t>(draggedAtomIndex)], settledDragged) > 0.75) {
        continue;
      }
      if (report.energy + 1e-3 < bestEnergy) {
        best = trial;
        bestEnergy = report.energy;
        bestReport = report;
      }
    }
  }

  coordinates = best;
  // Final polish on the winner, reverting if it wanders unsafe.
  mechanics.resetOptimizer();
  ForceFieldReport polished = optimizeMobileAtoms(
      mechanics, elements, bonds, formalCharges, coordinates, restLengths, -1, mobileAtoms, 6, 12);
  std::string polishReason;
  if (polished.ok && allCoordinatesFinite(coordinates) &&
      !geometryChangeIsUnsafe(reference, coordinates, bonds, restLengths, mobileAtoms, polishReason)) {
    bestReport = polished;
  } else {
    coordinates = best;
  }
  return bestReport;
}

// optimizeStep's limits. One request runs at most kOptimizeStepMaxIterations, so it always returns
// promptly; a run of them ends when the largest force on an atom is under kOptimizeSettledForce
// (kJ/(mol*Angstrom)), when kOptimizeIdleIterations pass without the energy falling by
// kOptimizeProgressEnergy (kJ/mol), or after kOptimizeRunMaxIterations.
constexpr std::size_t kOptimizeStepDefaultIterations = 10;
constexpr std::size_t kOptimizeStepMaxIterations = 50;
constexpr std::size_t kOptimizeRunMaxIterations = 10000;
constexpr std::size_t kOptimizeIdleIterations = 200;
constexpr double kOptimizeProgressEnergy = 0.001;
constexpr double kOptimizeSettledForce = 0.1;

// A shape of a session that keeps its seed, with everything that is true of that shape alone. It is saved
// and put back as one, so nothing of a refused step stays behind.
struct KeptShape {
  std::vector<Coordinate> coordinates;
  Holds holds;
  // The seed itself, to the last digit. It is printed exactly.
  bool untouched = false;
  // A flat seed that nothing has taken out of its plane yet.
  bool flat = false;
};

// The optimizeStep requests answered since the last run ended. While it is active the optimizer's state
// belongs to the current coordinates, so nothing else may move an atom without ending it.
struct OptimizeRun {
  bool active = false;
  std::size_t iterations = 0;
  std::size_t idleIterations = 0;
  double bestEnergy = std::numeric_limits<double>::infinity();
  // The most the next step may run: a quarter of a step that was refused, and twice one that was kept.
  std::size_t stepLimit = kOptimizeStepMaxIterations;
  std::vector<Coordinate> start;
  // On the way out of a flat or crowded shape a hydrogen may pass close to another atom. While `unfit` says
  // so (HeldStereo::unfit), this is the last shape before it, which the run leaves if it ends there.
  std::string unfit;
  KeptShape lastFit;
};

// What an optimizeStep request answers. stopReason is empty while the run goes on.
struct OptimizeStepResult {
  std::size_t iterationsRun = 0;
  double energy = std::numeric_limits<double>::quiet_NaN();
  double maxForce = std::numeric_limits<double>::quiet_NaN();
  double maxAtomMove = 0.0;
  std::string stopReason;
  std::string warning;
};

std::string optimizeStepResultJson(const OptimizeStepResult& result) {
  std::ostringstream out;
  out << "{\"iterationsRun\":" << result.iterationsRun;
  if (std::isfinite(result.energy)) {
    out << ",\"energy\":" << jsonNumber(result.energy);
  }
  if (std::isfinite(result.maxForce)) {
    out << ",\"maxForce\":" << jsonNumber(result.maxForce);
  }
  out << ",\"maxAtomMove\":" << jsonNumber(result.maxAtomMove)
      << ",\"settled\":" << (result.stopReason.empty() ? "false" : "true");
  if (!result.stopReason.empty()) {
    out << ",\"stopReason\":\"" << result.stopReason << "\"";
  }
  if (!result.warning.empty()) {
    out << ",\"warning\":\"" << jsonEscape(result.warning) << "\"";
  }
  out << "}";
  return out.str();
}

double largestAtomMove(const std::vector<Coordinate>& before, const std::vector<Coordinate>& after) {
  double largest = 0.0;
  for (std::size_t index = 0; index < before.size() && index < after.size(); ++index) {
    largest = std::max(largest, coordinateDistance(before[index], after[index]));
  }
  return largest;
}

Coordinate pointBetween(const Coordinate& from, const Coordinate& to, double share) {
  return {from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share, from.z + (to.z - from.z) * share};
}

// Two atoms closer than kSamePlaceAngstroms are taken as being in the same place, where the force between
// them has no direction or, for two hydrogens on one atom, no size. They are moved kApartAngstroms apart.
constexpr double kSamePlaceAngstroms = 0.1;
constexpr double kApartAngstroms = 0.3;

// A seed's bond shorter than this share of the two atoms' covalent radii is squeezed.
constexpr double kSqueezedBondShare = 0.7;

bool hasAtomsInOnePlace(const std::vector<Coordinate>& coordinates) {
  for (std::size_t first = 0; first < coordinates.size(); ++first) {
    for (std::size_t second = first + 1; second < coordinates.size(); ++second) {
      if (coordinateDistance(coordinates[first], coordinates[second]) < kSamePlaceAngstroms) {
        return true;
      }
    }
  }
  return false;
}

// Moves the later of two such atoms away in a direction that depends on its index alone (a spiral over a
// sphere, so that many atoms in one place spread evenly).
void separateAtomsInOnePlace(std::vector<Coordinate>& coordinates, const std::vector<bool>& mobileAtoms) {
  const double count = static_cast<double>(coordinates.size());
  for (std::size_t first = 0; first < coordinates.size(); ++first) {
    for (std::size_t second = first + 1; second < coordinates.size(); ++second) {
      if (!(coordinateDistance(coordinates[first], coordinates[second]) < kSamePlaceAngstroms)) {
        continue;
      }
      const std::size_t moved = mobileAtoms[second] ? second : first;
      if (!mobileAtoms[moved]) {
        continue;
      }
      const double height = 1.0 - 2.0 * (static_cast<double>(moved) + 0.5) / count;
      const double turn = 2.399963229728653 * static_cast<double>(moved);  // the golden angle
      const double across = std::sqrt(std::max(0.0, 1.0 - height * height));
      coordinates[moved].x += kApartAngstroms * across * std::cos(turn);
      coordinates[moved].y += kApartAngstroms * across * std::sin(turn);
      coordinates[moved].z += kApartAngstroms * height;
    }
  }
}

// A pull of a kept seed starts when the pointer is this far from the atom it took hold of; before that
// nothing moves, so a click does not. It is two pixels or so at an ordinary zoom.
constexpr double kPullStartAngstroms = 0.05;
// An atom that fell behind the pointer catches up by at most this much more than the pointer moves in a
// frame, so it is seen to move there.
constexpr double kCatchUpAngstroms = 0.5;
// The atom counts as being at the pointer within this distance.
constexpr double kAtPointerAngstroms = 0.001;
// A frame that brings a held-back atom less than this nearer the pointer is no progress, and a shape of the
// trail must have it this much nearer to be worth going back to.
constexpr double kProgressAngstroms = 0.05;
// How much nearer the pointer a second try must end to be worth the detour, how far the pointer must move
// for another one, and how many steps one may take.
constexpr double kDetourGainAngstroms = 0.3;
constexpr std::size_t kSecondTryMaxShapes = 40;
// The first step of a second try, and the shortest: a refused step is tried again at half the length.
constexpr double kSecondTryStepAngstroms = 0.5;
constexpr double kSecondTryLeastStepAngstroms = 0.06;
// How far apart the shapes of a pull's trail keep the pulled atom, how alike two shapes with the atom in one
// place must be to cut the loop between them, and how many shapes are kept.
constexpr double kTrailSpacingAngstroms = 0.1;
constexpr double kTrailLoopAngstroms = 0.3;
constexpr std::size_t kTrailMaxShapes = 400;
// After the settle of a release, the atoms SessionUFF keeps flat and those this many bonds from them settle
// on for at most kRingAreaRounds rounds of kRingAreaIterations, so the ring goes flat while the rest of the
// pull stays. They stop after kRingAreaQuietRounds rounds in a row in which no atom moves
// kRingAreaQuietAngstroms: one is not enough, as N-methyl beta-lactam's tilted methyl can move less than
// that in a round while still 0.3 to 0.5 A from flat. Counts, not a clock, so every computer agrees.
constexpr int kRingAreaBonds = 2;
constexpr std::size_t kRingAreaRounds = 40;
constexpr std::size_t kRingAreaIterations = 12;
constexpr std::size_t kRingAreaQuietRounds = 2;
constexpr double kRingAreaQuietAngstroms = 0.0002;

// The pull in progress in a session that keeps its seed.
struct Pull {
  int atom = -1;  // -1 while no atom is held
  bool started = false;
  bool behind = false;
  // On its way back along the trail. It goes the whole way: turning around earlier would only bring it to
  // what stopped it again.
  bool goingBack = false;
  Coordinate pointer{0.0, 0.0, 0.0};
  // The shapes the pull went through, the one before it first. Each was accepted, so the atom can always go
  // back along them.
  std::vector<KeptShape> trail;
  // While the atom is held back: a second try, one step a frame, from the first shape of the trail straight
  // toward the pointer. When it ends nearer the pointer, the atom takes the detour: back along the trail and
  // out along these. detourAt is the shape of it the atom is at.
  std::vector<KeptShape> secondTry;
  double secondTryStep = 0.0;
  bool detour = false;
  std::size_t detourAt = 0;
  // Where the pointer was when a second try ended no nearer; it is not repeated around there.
  bool triedInVain = false;
  Coordinate triedAt{0.0, 0.0, 0.0};
};

// One Interactive 3D session. The stream handle() writes every line the moment it is emitted; the
// string handle() the module exports returns one request's whole output, and takeDiagnostics()
// hands over the timing text.
class Engine3dSession {
public:
  // Continuous constrained drag is the product default: preserving FIRE optimizer state across
  // updateDrag frames gives the buttery Avogadro-like elastic motion. CHEMDRAFT_ENGINE3D_CONTINUOUS_DRAG=0
  // restores the legacy per-frame cold-reset for debugging/benchmarking. Annealed settle stays
  // opt-in (default off) pending the visual release-jump acceptance.
  Engine3dSession()
      : activeSession("engine3d-session-1"),
        timingEnabled(engine3dEnvFlagEnabled("CHEMDRAFT_ENGINE3D_TIMING")),
        annealSettleEnabled(engine3dEnvFlagEnabled("CHEMDRAFT_ENGINE3D_ANNEAL_SETTLE")),
        continuousDragEnabled(engine3dEnvFlagEnabled("CHEMDRAFT_ENGINE3D_CONTINUOUS_DRAG", true)),
        forceField(mechanics.lastReport()) {
    mechanics.setForceFieldReuseEnabled(!engine3dEnvFlagEnabled("CHEMDRAFT_ENGINE3D_NO_REUSE"));
  }

  // Handles one request line, writing each output line to `out` (and each timing line to
  // `diagnostics`) as soon as it is emitted.
  void handle(const std::string& line, std::ostream& out, std::ostream& diagnostics) {
    JsonValue request;
    const bool readable = JsonReader(line).read(request) && request.is(JsonValue::Kind::Object);
    const std::string type = request["type"].text;
    const std::string explicitSession = request["sessionId"].text;
    // Both go into the answers' JSON as they are here.
    const std::string id = request["requestId"].text.empty() ? "sidecar-request" : jsonEscape(request["requestId"].text);
    const std::string session = jsonEscape(explicitSession.empty() ? activeSession : explicitSession);
    if (!readable) {
      emitError(out, "sidecar-request", session, "Interactive 3D request is not a JSON object.");
      return;
    }

    // Scoped requests must carry their own sessionId (matches the shared parseEngine3DMessageLine
    // contract). Without this, a stale or malformed updateDrag with no sessionId would silently
    // fall back to activeSession and mutate the live session instead of being rejected.
    if (type != "createSession" && explicitSession.empty()) {
      emitError(out, id, session, "Interactive 3D request is missing sessionId.");
      return;
    }
    // Neither may a request for a session that was replaced, or disposed of, reach the live one.
    if (type != "createSession" && (!sessionOpen || explicitSession != activeSession)) {
      emitError(out, id, session, "Interactive 3D has no open session with this sessionId.");
      return;
    }

    if (type == "createSession") {
      handleCreateSession(
          request["input"], id, explicitSession.empty() ? activeSession : explicitSession, session, out, diagnostics);
    } else if (type == "ping") {
      emitOk(out, id, session);
      emitEvent(out, id, session, "heartbeat");
    } else if (type == "beginDrag" || type == "updateDrag" || type == "endDrag") {
      const std::string atomId = request["atomId"].text;
      const int draggedAtomIndex = atomIndexForId(atomIds, atomId);
      if (draggedAtomIndex < 0) {
        emitError(out, id, session, "Unknown dragged atom id.");
      } else if (type == "beginDrag") {
        handleBeginDrag(draggedAtomIndex, id, session, out, diagnostics);
      } else if (type == "updateDrag") {
        handleUpdateDrag(request, draggedAtomIndex, id, session, out, diagnostics);
      } else {
        handleEndDrag(draggedAtomIndex, id, session, out, diagnostics);
      }
    } else if (type == "optimizeStep") {
      handleOptimizeStep(request["iterations"], id, session, out, diagnostics);
    } else if (type == "commit") {
      handleCommit(id, session, out, diagnostics);
    } else if (type == "dispose") {
      emitOk(out, id, session);
      emitEvent(out, id, session, "closed");
      dragReferenceCoordinates.clear();
      pull = Pull{};
      optimizeRun = OptimizeRun{};
      sessionOpen = false;
    } else {
      emitError(out, id, session, "Unknown interactive 3D request type.");
    }
  }

  // Handles one request line and returns the complete lines it printed, each ending in "\n"
  // (empty when it printed none). Timing lines collect for takeDiagnostics().
  std::string handle(const std::string& line) {
    std::ostringstream output;
    handle(line, output, diagnostics_);
    return output.str();
  }

  // Returns the timing text written since the last call and clears it.
  std::string takeDiagnostics() {
    std::string diagnostics = diagnostics_.str();
    diagnostics_.str(std::string());
    diagnostics_.clear();
    return diagnostics;
  }

private:
  // `newSession` is the session's id, and `session` the same escaped for the answers.
  void handleCreateSession(
      const JsonValue& input,
      const std::string& id,
      const std::string& newSession,
      const std::string& session,
      std::ostream& out,
      std::ostream& diagnostics) {
    // V2000 only: parseMolfileGeometry reads V2000 fixed columns. Reject V3000 up front rather
    // than silently seeding default geometry (which would drop real connectivity/atom types).
    if (input["format"].text == "molfile-v3000") {
      emitError(out, id, session, "Interactive 3D sidecar supports molfile-v2000 only; molfile-v3000 is not parsed.");
      return;
    }
    const JsonValue& keepSeed = input["keepSeed"];
    if (!keepSeed.is(JsonValue::Kind::Missing) && !keepSeed.is(JsonValue::Kind::Boolean)) {
      emitError(out, id, session, "Interactive 3D keepSeed must be true or false.");
      return;
    }
    const std::vector<std::string> requestedAtomIds = stringItems(input["atomIdByMolfileIndex"]);
    const MolfileGeometry geometry =
        parseMolfileGeometry(input["molfile"].text, keepSeed.truth ? std::vector<std::string>() : requestedAtomIds);
    std::vector<Coordinate> initialCoordinates;
    if (keepSeed.truth) {
      const std::string problem = readKeptSeed(input, geometry, requestedAtomIds, initialCoordinates);
      if (!problem.empty()) {
        // Any other session makes up what a seed lacks; this one promises to keep the seed's.
        emitError(out, id, session, "Interactive 3D cannot keep the seed shape: " + problem + ".");
        return;
      }
    } else {
      initialCoordinates = coords3dByAtomIdValue(input["coords3dByAtomId"], requestedAtomIds);
    }
    keepsSeed = keepSeed.truth;
    atomIds = requestedAtomIds;
    graphSignature = input["graphSignature"].text;
    bondSignature = input["bondSignature"].text;
    coordinates = initialCoordinates.empty()
        ? (geometry.coordinates.empty() ? defaultCoordinatesForAtoms(atomIds) : geometry.coordinates)
        : initialCoordinates;
    elements = geometry.elements.empty() ? defaultElementsForAtoms(atomIds) : geometry.elements;
    bonds = geometry.bonds;
    formalCharges = geometry.formalCharges;
    isotopes = geometry.isotopes;
    if (coordinates.size() < atomIds.size()) {
      const std::vector<Coordinate> fallback = defaultCoordinatesForAtoms(atomIds);
      coordinates.insert(coordinates.end(), fallback.begin() + static_cast<long>(coordinates.size()), fallback.end());
    }
    if (elements.size() < atomIds.size()) {
      elements.resize(atomIds.size(), "C");
    }
    if (formalCharges.size() < atomIds.size()) {
      formalCharges.resize(atomIds.size(), 0);
    }
    if (!keepsSeed) {
      addDeterministicDepthJitter(coordinates);
    }
    restBondLengths = bondLengths(coordinates, bonds);
    if (keepsSeed) {
      lengthenShortRestBonds();
    }
    dragReferenceCoordinates.clear();
    mechanics.reset();
    optimizeRun = OptimizeRun{};
    pull = Pull{};
    seedUntouched = keepsSeed;
    seedIsFlat = keepsSeed && !flatShapeNormal(coordinates).isZero();
    seedCoordinates = coordinates;
    stereo = keepsSeed ? HeldStereo(elements, formalCharges, isotopes, bonds) : HeldStereo();
    holds = stereo.open(coordinates);
    forceField = mechanics.lastReport();
    activeSession = newSession;
    sessionOpen = true;
    emitOk(
        out, id, session,
        "{\"sessionId\":\"" + session + "\"" +
            (keepsSeed ? ",\"unheldStereo\":" + stereo.unheldJson(holds, atomIds) : "") + "}");
    emitReadyEvent(out, id, session, atomIds, coordinates, seedUntouched);
    emitCoordinatesChanged(out, id, session, coordinateRevision, atomIds, coordinates, "embed", seedUntouched);
    if (keepsSeed) {
      double force = 0.0;
      forceField = mechanics.evaluate(elements, bonds, formalCharges, coordinates, force);
    } else if (mechanics.usesAvogadro()) {
      const auto relaxStart = std::chrono::steady_clock::now();
      forceField = mechanics.optimize(elements, bonds, formalCharges, coordinates, -1, 18);
      emitEngine3dTiming(
          diagnostics,
          timingEnabled,
          "initial-relax",
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - relaxStart).count(),
          coordinates.size());
      if (!allCoordinatesFinite(coordinates)) {
        coordinates = initialCoordinates.empty()
            ? (geometry.coordinates.empty() ? defaultCoordinatesForAtoms(atomIds) : geometry.coordinates)
            : initialCoordinates;
        addDeterministicDepthJitter(coordinates);
        forceField = notRunForceFieldReport();
      } else {
        ++coordinateRevision;
        emitCoordinatesChanged(out, id, session, coordinateRevision, atomIds, coordinates, "initial-relax");
      }
    }
    emitEnergyChanged(out, id, session, forceField);
  }

  // A squeezed seed bond (coincident atoms or overlapping in projection) may grow to an ordinary length;
  // a zinc bond is never taken shorter than that. The guard uses the rest length as its stretch origin.
  void lengthenShortRestBonds() {
    for (std::size_t index = 0; index < bonds.size(); ++index) {
      double natural = 0.0;
      for (const int atom : {bonds[index].from, bonds[index].to}) {
        natural += Avogadro::Core::Elements::radiusCovalent(
            Avogadro::Core::Elements::atomicNumberFromSymbol(elements[static_cast<std::size_t>(atom)]));
      }
      const bool zinc = elements[static_cast<std::size_t>(bonds[index].from)] == "Zn" ||
                        elements[static_cast<std::size_t>(bonds[index].to)] == "Zn";
      if (restBondLengths[index] < (zinc ? natural : kSqueezedBondShare * natural)) {
        restBondLengths[index] = natural;
      }
    }
  }

  // Reads the coordinates of a seed that is to be kept, by atom id or, without coords3dByAtomId, from the
  // molfile. Returns what is wrong with the seed, or an empty string.
  static std::string readKeptSeed(
      const JsonValue& input,
      const MolfileGeometry& geometry,
      const std::vector<std::string>& atomIds,
      std::vector<Coordinate>& seed) {
    const JsonValue& byId = input["coords3dByAtomId"];
    const bool byMolfile = byId.is(JsonValue::Kind::Missing);
    if (!geometry.problem.empty()) {
      return geometry.problem;
    }
    if (atomIds.size() != input["atomIdByMolfileIndex"].items.size() || atomIds.size() != geometry.elements.size()) {
      return "atomIdByMolfileIndex does not name each of the molfile's " + std::to_string(geometry.elements.size()) +
          " atoms";
    }
    std::map<std::string, std::size_t> places;
    for (std::size_t index = 0; index < atomIds.size(); ++index) {
      if (atomIds[index].empty() || !places.emplace(atomIds[index], index).second) {
        return "atomIdByMolfileIndex has the atom id \"" + atomIds[index] + "\" empty or repeated";
      }
    }
    if (byMolfile) {
      seed = geometry.coordinates;
      const auto far = std::find_if_not(seed.begin(), seed.end(), isInRange);
      return far == seed.end()
          ? ""
          : "the molfile lacks a number under 100000 for x, y or z of atom " + std::to_string(far - seed.begin() + 1);
    }
    seed.resize(atomIds.size());
    std::vector<bool> given(atomIds.size(), false);
    for (std::size_t index = 0; index < byId.keys.size(); ++index) {
      const auto place = places.find(byId.keys[index]);
      if (place == places.end()) {
        return "coords3dByAtomId has the unknown atom id \"" + byId.keys[index] + "\"";
      }
      if (given[place->second]) {
        return "coords3dByAtomId has the atom id \"" + byId.keys[index] + "\" repeated";
      }
      given[place->second] = true;
      if (!readCoordinate(byId.items[index], seed[place->second])) {
        return "coords3dByAtomId lacks a number under 100000 for x, y or z of \"" + byId.keys[index] + "\"";
      }
    }
    const auto missing = std::find(given.begin(), given.end(), false);
    return missing == given.end()
        ? ""
        : "coords3dByAtomId lacks the atom \"" + atomIds[static_cast<std::size_t>(missing - given.begin())] + "\"";
  }

  void handleBeginDrag(
      int draggedAtomIndex, const std::string& id, const std::string& session, std::ostream& out, std::ostream& diagnostics) {
    emitOk(
        out, id, session,
        "{\"draggedAtomId\":\"" + jsonEscape(atomIds[static_cast<std::size_t>(draggedAtomIndex)]) + "\"}");
    if (keepsSeed) {
      if (pull.started) {
        // The host lost the end of another pull. Its shape has not settled, so it must not be the one a
        // refused settle of this pull goes back to.
        settleKeptPull(diagnostics);
        ++coordinateRevision;
        emitCoordinatesChanged(out, id, session, coordinateRevision, atomIds, coordinates, "settle", seedUntouched);
        emitEnergyChanged(out, id, session, forceField);
      }
      pull = Pull{};
      pull.atom = draggedAtomIndex;
    } else {
      endOptimizeRun();
      dragReferenceCoordinates = coordinates;
      mechanics.resetOptimizer();
    }
    out << "{\"protocolVersion\":" << kProtocolVersion
              << ",\"requestId\":\"" << id << ".event\",\"sessionId\":\"" << session
              << "\",\"type\":\"event\",\"eventType\":\"selectionChanged\","
              << "\"selectedAtomIds\":" << selectedAtomIdsJson(atomIds, draggedAtomIndex) << "}" << std::endl;
  }

  void handleUpdateDrag(
      const JsonValue& request,
      int draggedAtomIndex,
      const std::string& id,
      const std::string& session,
      std::ostream& out,
      std::ostream& diagnostics) {
    std::string result;
    if (keepsSeed) {
      Coordinate target{0.0, 0.0, 0.0};
      if (draggedAtomIndex != pull.atom) {
        emitError(out, id, session, "Interactive 3D holds no such atom: beginDrag takes hold of it.");
        return;
      }
      if (!readCoordinate(request["target"], target)) {
        emitError(out, id, session, "Interactive 3D updateDrag needs a target with a number under 100000 for x, y and z.");
        return;
      }
      result = pullTo(target, diagnostics);
    } else {
      const Coordinate target =
          targetCoordinateFromRequest(request, coordinates[static_cast<std::size_t>(draggedAtomIndex)]);
      const std::vector<Coordinate> reference = dragReferenceCoordinates.size() == coordinates.size()
          ? dragReferenceCoordinates
          : coordinates;
      endOptimizeRun();
      dragFrame(draggedAtomIndex, target, reference, {}, diagnostics);
    }
    ++coordinateRevision;
    emitOk(out, id, session, result);
    emitCoordinatesChanged(out, id, session, coordinateRevision, atomIds, coordinates, "drag", seedUntouched);
    emitEnergyChanged(out, id, session, forceField);
  }

  void handleEndDrag(
      int draggedAtomIndex, const std::string& id, const std::string& session, std::ostream& out, std::ostream& diagnostics) {
    if (keepsSeed && pull.atom >= 0 && draggedAtomIndex != pull.atom) {
      emitError(out, id, session, "Interactive 3D holds another atom.");
      return;
    }
    if (keepsSeed) {
      // Let go where it was taken: nothing was pulled, so nothing moves, and a run of optimizeStep goes on.
      if (pull.started) {
        settleKeptPull(diagnostics);
      }
      pull = Pull{};
    } else {
      endOptimizeRun();
      const std::vector<Coordinate> reference = dragReferenceCoordinates.size() == coordinates.size()
          ? dragReferenceCoordinates
          : coordinates;
      settlePull(draggedAtomIndex, reference, diagnostics);
      dragReferenceCoordinates.clear();
    }
    ++coordinateRevision;
    emitOk(out, id, session);
    emitCoordinatesChanged(out, id, session, coordinateRevision, atomIds, coordinates, "settle", seedUntouched);
    emitEnergyChanged(out, id, session, forceField);
  }

  void handleCommit(const std::string& id, const std::string& session, std::ostream& out, std::ostream& diagnostics) {
    const auto emit = [&] {
      emitCommit(
          out, id, session, coordinateRevision, graphSignature, bondSignature, atomIds, coordinates, forceField, seedUntouched);
    };
    if (!pull.started && optimizeRun.unfit.empty()) {
      emit();
      return;
    }
    // In the middle of a pull: what letting go here would leave. In an optimization at a shape it could not
    // end on: the last one it could. It is worked out on a force field of its own, and the pull or
    // the run goes on from where it was.
    const KeptShape current = currentShape();
    const ForceFieldReport currentReport = forceField;
    AvogadroMechanics ownMechanics;
    ownMechanics.setForceFieldReuseEnabled(!engine3dEnvFlagEnabled("CHEMDRAFT_ENGINE3D_NO_REUSE"));
    std::swap(mechanics, ownMechanics);
    if (pull.started) {
      settleKeptPull(diagnostics);
    } else {
      refuseShape(optimizeRun.lastFit, optimizeRun.unfit);
    }
    emit();
    std::swap(mechanics, ownMechanics);
    putBack(current);
    forceField = currentReport;
  }

  // One drag frame: puts the pulled atom at `target`, or as near it as its bonds reach, moves `riders` by
  // as much, relaxes the atoms around it a little, and keeps the rest of the molecule where `reference`
  // (the shape before the drag) had it.
  void dragFrame(
      int draggedAtomIndex,
      const Coordinate& target,
      const std::vector<Coordinate>& reference,
      const std::vector<int>& riders,
      std::ostream& diagnostics) {
    const Coordinate draggedFrom = coordinates[static_cast<std::size_t>(draggedAtomIndex)];
    coordinates[static_cast<std::size_t>(draggedAtomIndex)] = target;
    clampToDragReach(coordinates, draggedAtomIndex, riders);
    const Coordinate constrainedTarget = coordinates[static_cast<std::size_t>(draggedAtomIndex)];
    for (const int rider : riders) {
      Coordinate& ridden = coordinates[static_cast<std::size_t>(rider)];
      ridden.x += constrainedTarget.x - draggedFrom.x;
      ridden.y += constrainedTarget.y - draggedFrom.y;
      ridden.z += constrainedTarget.z - draggedFrom.z;
    }
    if (mechanics.usesAvogadro()) {
      // Continuous mode: preserve optimizer state (FIRE momentum) across updates so the
      // molecule flows viscously around the moving constraint instead of cold-restarting
      // each frame. Legacy mode cold-resets per update. Either way the geometry guard still
      // resets the optimizer when it reverts an unsafe step. The shape before the drag is the
      // pre-pull shape a recovery from the pull is measured against (optimizeWithGeometryGuard).
      if (!continuousDragEnabled) {
        mechanics.resetOptimizer();
      }
      const PrePullShape prePull(reference, elements, bonds);
      const std::vector<bool> mobileAtoms = localDragMobileAtoms(
          coordinates.size(),
          bonds,
          draggedAtomIndex,
          4,
          false);
      const auto dragStart = std::chrono::steady_clock::now();
      forceField = optimizeWithGeometryGuard(
          mechanics,
          elements,
          bonds,
          formalCharges,
          coordinates,
          restBondLengths,
          draggedAtomIndex,
          3,
          mobileAtoms,
          &prePull);
      emitEngine3dTiming(
          diagnostics,
          timingEnabled,
          "updateDrag",
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - dragStart).count(),
          coordinates.size());
      if (!forceField.ok || !allCoordinatesFinite(coordinates)) {
        coordinates = reference;
        coordinates[static_cast<std::size_t>(draggedAtomIndex)] = constrainedTarget;
      } else {
        removeOptimizerRigidBodyDrift(
            reference, coordinates, draggedAtomIndex, &constrainedTarget, &riders,
            keepsSeed ? kCatchUpAngstroms : std::numeric_limits<double>::infinity());
      }
    } else {
      applyProtocolScoutDrag(coordinates, bonds, draggedAtomIndex, constrainedTarget.x - reference[static_cast<std::size_t>(draggedAtomIndex)].x, constrainedTarget.y - reference[static_cast<std::size_t>(draggedAtomIndex)].y);
      coordinates[static_cast<std::size_t>(draggedAtomIndex)] = constrainedTarget;
      forceField = mechanics.lastReport();
    }
  }

  // Brings the pulled atom of `shape` back to where a drag may stretch its bonds.
  void clampToDragReach(std::vector<Coordinate>& shape, int draggedAtomIndex, const std::vector<int>& riders) const {
    clampDraggedAtomToBondReach(shape, bonds, restBondLengths, draggedAtomIndex, 4, 2.05, 2.55, &riders);
  }

  // The settle after a pull: relaxes the atoms around the pulled one, back toward `reference`, the shape
  // before the pull, then lets only the ring area among them settle on (settleRingArea).
  void settlePull(int draggedAtomIndex, const std::vector<Coordinate>& reference, std::ostream& diagnostics) {
    clampDraggedAtomToBondReach(
        coordinates,
        bonds,
        restBondLengths,
        draggedAtomIndex,
        4,
        2.05,
        2.55);
    if (!mechanics.usesAvogadro()) {
      return;
    }
    mechanics.resetOptimizer();
    const std::vector<bool> mobileAtoms = localDragMobileAtoms(
        coordinates.size(),
        bonds,
        draggedAtomIndex,
        5,
        true);
    const auto settleStart = std::chrono::steady_clock::now();
    // The settle relaxes the pulled shape back toward the shape before the drag, the pre-pull
    // shape its steps are measured against when they recover from the pull
    // (optimizeWithGeometryGuard). The annealed settle below passes none, so its trials are
    // judged, and its passes run, as before.
    const PrePullShape prePull(reference, elements, bonds);
    forceField = optimizeMobileAtoms(
        mechanics,
        elements,
        bonds,
        formalCharges,
        coordinates,
        restBondLengths,
        -1,
        mobileAtoms,
        8,
        12,
        &prePull);
    if (forceField.ok && forceField.status != "guarded") {
      settleRingArea(mobileAtoms, prePull, reference);
    }
    emitEngine3dTiming(
        diagnostics,
        timingEnabled,
        "endDrag-settle",
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - settleStart).count(),
        coordinates.size());
    if (!forceField.ok || !allCoordinatesFinite(coordinates)) {
      coordinates = reference;
    } else {
      clampDraggedAtomToBondReach(
          coordinates,
          bonds,
          restBondLengths,
          draggedAtomIndex,
          3,
          1.28,
          1.72);
      removeOptimizerRigidBodyDrift(reference, coordinates, draggedAtomIndex, nullptr);
    }
    // Env-gated torsion-trial refinement, layered on top of the deterministic settle.
    // endDrag-only; reuses the same mobile shell and geometry guard. Emits reason "settle"
    // unchanged (no protocol surface) — observability is the endDrag-anneal timing line.
    if (annealSettleEnabled && forceField.ok && allCoordinatesFinite(coordinates)) {
      std::size_t annealTrials = 0;
      const auto annealStart = std::chrono::steady_clock::now();
      const ForceFieldReport annealedReport = annealedSettle(
          mechanics,
          elements,
          bonds,
          formalCharges,
          coordinates,
          restBondLengths,
          reference,
          draggedAtomIndex,
          mobileAtoms,
          annealTrials);
      emitEngine3dTiming(
          diagnostics,
          timingEnabled,
          "endDrag-anneal",
          std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - annealStart).count(),
          coordinates.size(),
          "trials=" + std::to_string(annealTrials));
      if (!allCoordinatesFinite(coordinates)) {
        coordinates = reference;
      } else {
        forceField = annealedReport;
        clampDraggedAtomToBondReach(
            coordinates,
            bonds,
            restBondLengths,
            draggedAtomIndex,
            3,
            1.28,
            1.72);
        removeOptimizerRigidBodyDrift(reference, coordinates, draggedAtomIndex, nullptr);
      }
    }
  }

  // Lets the ring area settle on: the atoms SessionUFF keeps flat and those up to kRingAreaBonds from them,
  // of the ones mobileAtoms frees. Without such atoms nothing runs. forceField keeps the report of the last
  // accepted round. A refused round counts as quiet; a failed one, or one without an energy, ends the rounds
  // with the shape before it. In a session that keeps its seed, a shape that settleKeptPull would refuse
  // (stereo.broken, stereo.unfit against `reference`, the shape before the pull) gives way to the shape,
  // report and optimizer the 8 rounds left, so the extra rounds never cost a pull.
  void settleRingArea(
      const std::vector<bool>& mobileAtoms, const PrePullShape& prePull, const std::vector<Coordinate>& reference) {
    std::vector<bool> area(coordinates.size(), false);
    mechanics.markFlatTermAtoms(area);
    for (int step = 0; step < kRingAreaBonds; ++step) {
      std::vector<bool> next = area;
      for (const Bond& bond : bonds) {
        const auto from = static_cast<std::size_t>(bond.from), to = static_cast<std::size_t>(bond.to);
        if (bond.from >= 0 && bond.to >= 0 && from < area.size() && to < area.size() && (area[from] || area[to])) {
          next[from] = true;
          next[to] = true;
        }
      }
      area = std::move(next);
    }
    for (std::size_t index = 0; index < area.size(); ++index) {
      area[index] = area[index] && index < mobileAtoms.size() && mobileAtoms[index];
    }
    if (!hasMobileAtoms(area)) {
      return;
    }
    const std::vector<Coordinate> settled = coordinates;
    const ForceFieldReport settledReport = forceField;
    const AvogadroMechanics::OptimizerMemory settledOptimizer = mechanics.optimizerMemory();
    // The atoms free to move change, so the optimizer's history no longer fits.
    mechanics.resetOptimizer();
    std::size_t quiet = 0;
    for (std::size_t round = 0; round < kRingAreaRounds && quiet < kRingAreaQuietRounds; ++round) {
      const std::vector<Coordinate> before = coordinates;
      const ForceFieldReport report = optimizeWithGeometryGuard(
          mechanics, elements, bonds, formalCharges, coordinates, restBondLengths, -1, kRingAreaIterations, area,
          &prePull);
      if (!report.ok || !std::isfinite(report.energy) || !allCoordinatesFinite(coordinates)) {
        coordinates = before;
        break;
      }
      if (report.status != "guarded") {
        forceField = report;
      }
      quiet = largestAtomMove(before, coordinates) < kRingAreaQuietAngstroms ? quiet + 1 : 0;
    }
    // The optimizer's history is the ring area's alone, so a settle after this one starts cold.
    mechanics.resetOptimizer();
    if (keepsSeed && !(stereo.broken(holds, coordinates).empty() &&
                       stereo.unfit(holds, seedCoordinates, reference, coordinates).empty())) {
      coordinates = settled;
      forceField = settledReport;
      mechanics.restoreOptimizer(settledOptimizer);
    }
    mechanics.restoreLastReport(forceField);
  }

  // ---- A session that keeps its seed

  KeptShape currentShape() const {
    return {coordinates, holds, seedUntouched, seedIsFlat};
  }

  void putBack(const KeptShape& shape) {
    coordinates = shape.coordinates;
    holds = shape.holds;
    seedUntouched = shape.untouched;
    seedIsFlat = shape.flat;
  }

  // The current coordinates are accepted as a shape of the molecule: `settled`, or on the way there.
  void acceptShape(bool settled) {
    seedUntouched = false;
    seedIsFlat = false;
    if (settled) {
      stereo.adopt(coordinates, holds);
    }
  }

  // Moves apart what no force could: a flat shape's atoms out of its plane, and atoms in one place.
  void freeTrappedAtoms(const std::vector<bool>& mobileAtoms) {
    if (seedIsFlat) {
      leavePlane(coordinates, mobileAtoms, flatShapeNormal(coordinates));
    }
    separateAtomsInOnePlace(coordinates, mobileAtoms);
  }

  // Goes back to `kept` and reports, with its energy, why the shape after it was refused.
  void refuseShape(const KeptShape& kept, const std::string& reason) {
    putBack(kept);
    reportCurrentShape("guarded", reason);
  }

  void reportCurrentShape(const std::string& status, const std::string& warning) {
    mechanics.resetOptimizer();
    double force = 0.0;
    forceField = mechanics.evaluate(elements, bonds, formalCharges, coordinates, force);
    if (forceField.ok) {
      forceField.status = status;
      forceField.warning = warning;
    }
  }

  // Why the last step's result can't be kept, or an empty string.
  std::string stepRefusal() const {
    if (forceField.status == "guarded" || forceField.status == "failed") {
      return forceField.warning;
    }
    return stereo.broken(holds, coordinates);
  }

  Coordinate& pulledAtom() {
    return coordinates[static_cast<std::size_t>(pull.atom)];
  }

  // Follows the pointer to `target`, and returns the updateDrag result: how far the atom is from it and, when
  // that is more than nothing, what holds the atom back.
  // The hydrogens (and any other atom bonded only to the pulled one) ride along with it: left behind, they
  // are squeezed together as it passes between them, and UFF, whose angle term has no slope at 0 degrees,
  // does not part them again.
  // The atom goes straight toward the pointer. If that would break the stereo or the geometry it goes as many
  // quarters of the way as it can, the atoms around it relaxing after each. When that brings it no nearer it
  // goes back along the pull's trail to the shape nearest the pointer, so a pointer that comes back always
  // takes the atom with it. With nothing nearer there, it stays and the atoms around it relax, while a second
  // try looks for another way.
  std::string pullTo(const Coordinate& target, std::ostream& diagnostics) {
    if (!pull.started) {
      const double distance = coordinateDistance(pulledAtom(), target);
      if (distance <= kPullStartAngstroms) {
        return pullResultJson(distance, "");
      }
      endOptimizeRun();
      mechanics.resetOptimizer();
      pull.started = true;
      pull.pointer = pulledAtom();
      pull.trail = {currentShape()};
    }
    const double mostCatchUp = coordinateDistance(target, pull.pointer) + kCatchUpAngstroms;
    pull.pointer = target;
    if (pull.goingBack) {
      pull.goingBack = goBackToward(target, mostCatchUp);
    }
    const char* heldBy = "catching-up";
    const bool tookDetour = pull.detour && takeDetour(target, mostCatchUp);
    if (!pull.goingBack && !tookDetour) {
      const std::vector<int> riders = terminalLigands(coordinates.size(), bonds, pull.atom);
      const Coordinate from = pulledAtom();
      const std::vector<Coordinate> start = coordinates;
      std::vector<Coordinate> reached = coordinates;
      reached[static_cast<std::size_t>(pull.atom)] = target;
      clampToDragReach(reached, pull.atom, riders);
      Coordinate goal = reached[static_cast<std::size_t>(pull.atom)];
      const double distance = coordinateDistance(from, goal);
      if (pull.behind && distance > mostCatchUp) {
        goal = pointBetween(from, goal, mostCatchUp / distance);
      } else {
        heldBy = "reach";
      }
      const std::string refused = stepTo(goal, riders, diagnostics);
      int quarters = 0;
      if (!refused.empty()) {
        heldBy = refusedByStereo ? "stereo" : "geometry";
        while (quarters < 3 && stepTo(pointBetween(from, goal, (quarters + 1) * 0.25), riders, diagnostics).empty()) {
          ++quarters;
        }
      }
      if (coordinateDistance(pulledAtom(), target) > coordinateDistance(from, target) - kProgressAngstroms) {
        pull.goingBack = goBackToward(target, std::max(0.0, mostCatchUp - largestAtomMove(start, coordinates)));
      }
      if (!refused.empty() && quarters == 0 && !pull.goingBack && !stepTo(from, riders, diagnostics).empty()) {
        reportCurrentShape("guarded", refused);
      }
      if (refused.empty() || pull.goingBack) {
        pull.secondTry.clear();
      } else {
        trySecondWay(target, riders, diagnostics);
      }
    }
    const double left = coordinateDistance(pulledAtom(), target);
    pull.behind = left > kAtPointerAngstroms;
    return pullResultJson(left, pull.behind ? heldBy : "");
  }

  static std::string pullResultJson(double atomToTarget, const std::string& heldBy) {
    return "{\"atomToTarget\":" + jsonNumber(atomToTarget) + (heldBy.empty() ? "" : ",\"heldBy\":\"" + heldBy + "\"") + "}";
  }

  // One drag frame toward `goal`. Returns why it can't be kept, after putting the shape it started from
  // back, or an empty string.
  std::string stepTo(const Coordinate& goal, const std::vector<int>& riders, std::ostream& diagnostics) {
    const KeptShape before = currentShape();
    const ForceFieldReport reportBefore = forceField;
    std::vector<bool> freed = allAtomsMobileExcept(coordinates.size(), pull.atom);
    freeTrappedAtoms(freed);
    dragFrame(pull.atom, goal, pull.trail.front().coordinates, riders, diagnostics);
    const std::string refused = stepRefusal();
    if (!refused.empty()) {
      refusedByStereo = forceField.status != "guarded" && forceField.status != "failed";
      putBack(before);
      forceField = reportBefore;
      mechanics.resetOptimizer();
      return refused;
    }
    acceptShape(false);
    leaveTrail();
    return "";
  }

  // Adds the current shape to the pull's trail once the atom is far enough from the last one, and cuts a
  // loop the trail has made.
  void leaveTrail() {
    const std::size_t atom = static_cast<std::size_t>(pull.atom);
    const auto isNear = [&](const KeptShape& shape) {
      return coordinateDistance(shape.coordinates[atom], coordinates[atom]) < kTrailSpacingAngstroms;
    };
    if (isNear(pull.trail.back())) {
      return;
    }
    for (std::size_t index = 0; index + 1 < pull.trail.size(); ++index) {
      if (isNear(pull.trail[index]) && largestAtomMove(pull.trail[index].coordinates, coordinates) < kTrailLoopAngstroms) {
        pull.trail.resize(index + 1);
        return;
      }
    }
    pull.trail.push_back(currentShape());
    if (pull.trail.size() > kTrailMaxShapes) {
      for (std::size_t index = 1; 2 * index < pull.trail.size(); ++index) {
        pull.trail[index] = std::move(pull.trail[2 * index]);
      }
      pull.trail.resize((pull.trail.size() + 1) / 2);
    }
  }

  // Takes the atom back along the trail, no atom moving more than `most`, toward the shape of it that is
  // nearest the target. False when none is nearer than the atom already is.
  bool goBackToward(const Coordinate& target, double most) {
    const std::size_t atom = static_cast<std::size_t>(pull.atom);
    const double here = coordinateDistance(pulledAtom(), target);
    double nearest = here - (pull.goingBack ? 0.0 : kProgressAngstroms);
    std::size_t goal = pull.trail.size();
    for (std::size_t index = 0; index < pull.trail.size(); ++index) {
      const double distance = coordinateDistance(pull.trail[index].coordinates[atom], target);
      if (distance < nearest) {
        nearest = distance;
        goal = index;
      }
    }
    if (goal == pull.trail.size()) {
      // None is that much nearer. But an atom held a little short of where the pull began, the pointer back
      // there, still comes home: straight to the shape the pull began from.
      const double start = coordinateDistance(pull.trail.front().coordinates[atom], target);
      if (!(here > kAtPointerAngstroms && start <= kPullStartAngstroms && start < here)) {
        return false;
      }
      pull.trail.resize(1);
      goal = 0;
    }
    goBackTo(goal, most);
    return true;
  }

  void goBackTo(std::size_t goal, double most) {
    while (true) {
      // The shortest way: straight to the first shape no atom has far to go to.
      for (std::size_t index = goal; index + 1 < pull.trail.size(); ++index) {
        if (largestAtomMove(pull.trail[index].coordinates, coordinates) <= most) {
          pull.trail.resize(index + 1);
          break;
        }
      }
      if (!moveTo(pull.trail.back(), most) || pull.trail.size() == goal + 1 || !(most > 0.0)) {
        break;
      }
      pull.trail.pop_back();
    }
    reportCurrentShape("running", "");
  }

  // Takes the molecule toward `next`, no atom moving more than `most`, and takes the way off `most`. False
  // when it is not there yet. Should a shape on the way break what is held, it goes there at once: a way back
  // is never closed.
  bool moveTo(const KeptShape& next, double& most) {
    const double step = largestAtomMove(next.coordinates, coordinates);
    if (step > most) {
      std::vector<Coordinate> between = coordinates;
      for (std::size_t index = 0; index < between.size(); ++index) {
        between[index] = pointBetween(coordinates[index], next.coordinates[index], most / step);
      }
      if (stereo.broken(holds, between, true).empty()) {
        coordinates = between;
        return false;
      }
    }
    putBack(next);
    most -= step;
    return true;
  }

  // One more step of the second try. The atom itself stays where it is.
  void trySecondWay(
      const Coordinate& target, const std::vector<int>& riders, std::ostream& diagnostics) {
    const double left = coordinateDistance(pulledAtom(), target);
    if (left <= kDetourGainAngstroms ||
        (pull.triedInVain && coordinateDistance(target, pull.triedAt) < kDetourGainAngstroms)) {
      return;
    }
    pull.triedInVain = false;
    if (pull.secondTry.empty()) {
      pull.secondTry = {pull.trail.front()};
      pull.secondTryStep = kSecondTryStepAngstroms;
    }
    const KeptShape current = currentShape();
    const ForceFieldReport currentReport = forceField;
    std::vector<KeptShape> trail = std::move(pull.trail);
    pull.trail = {pull.secondTry.front()};
    putBack(pull.secondTry.back());
    mechanics.resetOptimizer();

    const Coordinate from = pulledAtom();
    std::vector<Coordinate> reached = coordinates;
    reached[static_cast<std::size_t>(pull.atom)] = target;
    clampToDragReach(reached, pull.atom, riders);
    const Coordinate goal = reached[static_cast<std::size_t>(pull.atom)];
    const double distance = coordinateDistance(from, goal);
    const double step = std::min(distance, pull.secondTryStep);
    const bool stepped =
        stepTo(distance > step ? pointBetween(from, goal, step / distance) : goal, riders, diagnostics).empty();
    const double tryLeft = coordinateDistance(pulledAtom(), target);
    if (stepped) {
      pull.secondTry.push_back(currentShape());
      pull.secondTryStep = std::min(kSecondTryStepAngstroms, 2.0 * step);
    } else {
      pull.secondTryStep = 0.5 * step;
    }
    const bool stopped = stepped ? tryLeft > coordinateDistance(from, target) - std::min(kProgressAngstroms, 0.5 * step)
                                 : pull.secondTryStep < kSecondTryLeastStepAngstroms;
    if (stopped || tryLeft <= kProgressAngstroms || pull.secondTry.size() >= kSecondTryMaxShapes) {
      pull.detour = pull.secondTry.size() > 1 && tryLeft < left - kDetourGainAngstroms;
      pull.detourAt = 0;
      if (!pull.detour) {
        pull.triedInVain = true;
        pull.triedAt = target;
        pull.secondTry.clear();
      }
    }

    putBack(current);
    forceField = currentReport;
    pull.trail = std::move(trail);
    mechanics.resetOptimizer();
  }

  // One frame of the detour: straight to the farthest shape of the second try no atom has more than `most` to
  // go to, or else back along the trail to where the two ways part, and from there from shape to shape. It
  // ends early, and this returns false, when the pointer has moved to where the atom already is nearer.
  bool takeDetour(const Coordinate& target, double most) {
    const std::size_t atom = static_cast<std::size_t>(pull.atom);
    if (coordinateDistance(pull.secondTry.back().coordinates[atom], target) >
        coordinateDistance(pulledAtom(), target) - kProgressAngstroms) {
      pull.detour = false;
      pull.secondTry.clear();
      return false;
    }
    std::size_t next = pull.secondTry.size() - 1;
    while (next > pull.detourAt && largestAtomMove(pull.secondTry[next].coordinates, coordinates) > most) {
      --next;
    }
    if (next == pull.detourAt) {
      if (next == 0 && largestAtomMove(pull.trail.front().coordinates, coordinates) > 0.0) {
        goBackTo(0, most);
        return true;
      }
      ++next;
    }
    pull.detourAt = next;
    if (!moveTo(pull.secondTry[next], most)) {
      pull.secondTry.insert(pull.secondTry.begin() + static_cast<long>(next), currentShape());
    }
    pull.trail.assign(pull.secondTry.begin(), pull.secondTry.begin() + static_cast<long>(next) + 1);
    reportCurrentShape("running", "");
    if (next + 1 == pull.secondTry.size()) {
      pull.detour = false;
      pull.secondTry.clear();
    }
    return true;
  }

  // Lets the pulled atom go: settles the shape, and goes back to the one before the pull when the result
  // breaks what is held, leaves a hydrogen on another atom, or was refused with its bonds still stretched.
  // Only the settled shape is judged: in the middle of a settle a center can flatten, and a hydrogen pass
  // close to another atom, and recover.
  void settleKeptPull(std::ostream& diagnostics) {
    const KeptShape before = pull.trail.front();
    settlePull(pull.atom, before.coordinates, diagnostics);
    std::string refused = stepRefusal();
    if (refused.empty()) {
      refused = stereo.unfit(holds, seedCoordinates, before.coordinates, coordinates);
      // Two hydrogens the pull pressed together may part, and a ligand swing back, when every atom gives way.
      if (!refused.empty() && mechanics.usesAvogadro()) {
        const PrePullShape prePull(before.coordinates, elements, bonds);
        forceField = optimizeMobileAtoms(
            mechanics, elements, bonds, formalCharges, coordinates, restBondLengths, -1,
            allAtomsMobile(coordinates.size()), 8, 12, &prePull);
        refused = stepRefusal();
        if (refused.empty()) {
          refused = stereo.unfit(holds, seedCoordinates, before.coordinates, coordinates);
        }
      }
    }
    if (refused.empty()) {
      acceptShape(true);
    } else {
      refuseShape(before, refused);
    }
  }

  // ---- optimizeStep

  // Runs one chunk of an optimization of the whole molecule: up to `iterations` more of the run in
  // progress, or the first of a new one. A step that can't be kept is undone, and the next request tries
  // a quarter of its iterations, which move each atom less; the run ends when a single one is refused.
  void handleOptimizeStep(
      const JsonValue& requested,
      const std::string& id,
      const std::string& session,
      std::ostream& out,
      std::ostream& diagnostics) {
    if (!requested.is(JsonValue::Kind::Missing) &&
        !(requested.is(JsonValue::Kind::Number) && std::isfinite(requested.number) && requested.number >= 1.0 &&
          std::floor(requested.number) == requested.number)) {
      emitError(out, id, session, "Interactive 3D optimizeStep iterations must be a whole number of at least 1.");
      return;
    }
    OptimizeStepResult result;
    if (pull.atom >= 0 || !dragReferenceCoordinates.empty()) {
      // Between beginDrag and endDrag the shape follows the pull; a step here would take the atom back.
      result.stopReason = "atom-held";
      emitOk(out, id, session, optimizeStepResultJson(result));
      return;
    }
    const std::size_t iterations = requested.is(JsonValue::Kind::Missing)
        ? kOptimizeStepDefaultIterations
        : static_cast<std::size_t>(std::min(static_cast<double>(kOptimizeStepMaxIterations), requested.number));

    const auto stepStart = std::chrono::steady_clock::now();
    KeptShape before = currentShape();
    const std::vector<bool> allMobile = allAtomsMobile(coordinates.size());
    bool converged = false;
    if (!optimizeRun.active) {
      mechanics.resetOptimizer();
      if (!keepsSeed) {
        // Nothing is held from the seed on, so this run holds what it starts from.
        stereo = HeldStereo(elements, formalCharges, isotopes, bonds);
        holds = stereo.open(coordinates);
        seedCoordinates = coordinates;
        // A refused step puts `before` back, and the run's last fit is `before`: both must hold what the run
        // holds, one state per element of the new table.
        before.holds = holds;
      }
      mechanics.setRestraints(stereo.cumuleneRestraints(holds, coordinates));
      forceField = mechanics.evaluate(elements, bonds, formalCharges, coordinates, result.maxForce);
      if (!forceField.ok) {
        result.maxForce = std::numeric_limits<double>::quiet_NaN();
        result.stopReason = "unavailable";
        result.warning = forceField.warning;
        emitOk(out, id, session, optimizeStepResultJson(result));
        emitEnergyChanged(out, id, session, forceField);
        return;
      }
      optimizeRun = OptimizeRun{};
      optimizeRun.active = true;
      optimizeRun.start = coordinates;
      optimizeRun.lastFit = before;
      converged = !seedIsFlat && !hasAtomsInOnePlace(coordinates) && isAtRest(result.maxForce);
    }

    std::string refused;
    if (!converged) {
      const std::size_t stepIterations = std::min(iterations, optimizeRun.stepLimit);
      const std::size_t ranBefore = mechanics.iterationsRun();
      freeTrappedAtoms(allMobile);
      mechanics.setRestraints(stereo.cumuleneRestraints(holds, coordinates));
      forceField = optimizeWithGeometryGuard(
          mechanics, elements, bonds, formalCharges, coordinates, restBondLengths, -1, stepIterations, allMobile);
      refused = stepRefusal();
      result.iterationsRun = mechanics.iterationsRun() - ranBefore;
      optimizeRun.iterations += std::max<std::size_t>(1, result.iterationsRun);
      if (refused.empty()) {
        optimizeRun.stepLimit = std::min(kOptimizeStepMaxIterations, stepIterations * 2);
        result.maxForce = mechanics.largestForce();
        result.maxAtomMove = largestAtomMove(before.coordinates, coordinates);
        if (mechanics.energy() < optimizeRun.bestEnergy - kOptimizeProgressEnergy) {
          optimizeRun.bestEnergy = mechanics.energy();
          optimizeRun.idleIterations = 0;
        } else {
          optimizeRun.idleIterations += std::max<std::size_t>(1, result.iterationsRun);
        }
        ++coordinateRevision;
        acceptShape(false);
        optimizeRun.unfit = stereo.unfit(holds, seedCoordinates, optimizeRun.start, coordinates);
        if (optimizeRun.unfit.empty()) {
          optimizeRun.lastFit = currentShape();
        }
        converged = optimizeRun.unfit.empty() && isAtRest(result.maxForce);
      } else {
        const bool failed = forceField.status == "failed";
        refuseShape(before, refused);
        result.maxForce = std::numeric_limits<double>::quiet_NaN();
        if (failed) {
          result.stopReason = "failed";
        } else if (stepIterations == 1) {
          result.stopReason = "refused";
        }
        optimizeRun.stepLimit = std::max<std::size_t>(1, stepIterations / 4);
      }
    }

    result.energy = forceField.energy;
    result.warning = forceField.warning;
    if (converged) {
      result.stopReason = "converged";
    } else if (result.stopReason.empty()) {
      if ((refused.empty() && mechanics.stalled()) || optimizeRun.idleIterations >= kOptimizeIdleIterations) {
        result.stopReason = "no-progress";
      } else if (optimizeRun.iterations >= kOptimizeRunMaxIterations) {
        result.stopReason = "iteration-limit";
      }
    }
    if (refused.empty()) {
      forceField.status = result.stopReason.empty() ? "running" : converged ? "converged" : "not-converged";
    }
    const std::string unfit = optimizeRun.unfit;
    // A step that was undone sends no coordinates, unless the run ends here and goes back further.
    const bool sendsShape = refused.empty() || (!result.stopReason.empty() && !unfit.empty());
    if (!result.stopReason.empty()) {
      endOptimizeRun();
      if (!unfit.empty()) {
        ++coordinateRevision;
        reportCurrentShape("guarded", unfit);
        result.stopReason = "refused";
        result.energy = forceField.energy;
        result.maxForce = std::numeric_limits<double>::quiet_NaN();
        result.warning = unfit;
        result.maxAtomMove = largestAtomMove(before.coordinates, coordinates);
      }
    }
    emitEngine3dTiming(
        diagnostics,
        timingEnabled,
        "optimizeStep",
        std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - stepStart).count(),
        coordinates.size());
    emitOk(out, id, session, optimizeStepResultJson(result));
    if (sendsShape) {
      emitCoordinatesChanged(
          out, id, session, coordinateRevision, atomIds, coordinates, "optimize", seedUntouched);
    }
    emitEnergyChanged(out, id, session, forceField);
  }

  // A shape has converged when it has an energy, no atom feels more than a negligible force, and no
  // hydrogen is caught on another atom.
  bool isAtRest(double largestForce) const {
    return largestForce <= kOptimizeSettledForce && std::isfinite(forceField.energy) &&
        !stereo.hasHydrogenOnAtom(coordinates);
  }

  // The optimizer's state is good only for the coordinates an optimizeStep left, so whatever else is about
  // to move an atom ends the run first. Without a run there is nothing to drop.
  void endOptimizeRun() {
    if (optimizeRun.active) {
      if (!optimizeRun.unfit.empty()) {
        putBack(optimizeRun.lastFit);
      }
      if (!seedUntouched) {
        acceptShape(true);
      }
      optimizeRun = OptimizeRun{};
      mechanics.resetOptimizer();
      mechanics.setRestraints({});
    }
  }

  std::string activeSession;
  // From a createSession that was accepted until its dispose.
  bool sessionOpen = false;
  std::string graphSignature;
  std::string bondSignature;
  unsigned int coordinateRevision = 0;
  std::vector<std::string> atomIds;
  std::vector<std::string> elements;
  std::vector<Coordinate> coordinates;
  std::vector<Bond> bonds;
  std::vector<int> formalCharges;
  std::vector<int> isotopes;
  std::vector<double> restBondLengths;
  // createSession's keepSeed: open on the seed as given, and hold every later shape to its stereo.
  bool keepsSeed = false;
  std::vector<Coordinate> seedCoordinates;
  // What KeptShape saves beside the coordinates.
  Holds holds;
  bool seedUntouched = false;
  bool seedIsFlat = false;
  // The molecule's table of held elements. An ordinary session makes one for each optimizeStep run.
  HeldStereo stereo;
  Pull pull;
  // Whether the last step stepTo refused broke what is held, or the geometry.
  bool refusedByStereo = false;
  OptimizeRun optimizeRun;
  AvogadroMechanics mechanics;
  const bool timingEnabled;
  const bool annealSettleEnabled;
  const bool continuousDragEnabled;
  ForceFieldReport forceField;
  // The shape an ordinary session's drag began from; empty while no atom is held.
  std::vector<Coordinate> dragReferenceCoordinates;
  std::ostringstream diagnostics_;
};

// The module's identity, the same engine object a commit reports, plus the protocol version.
std::string buildInfo() {
  return std::string("{\"name\":\"") + kEngineName + "\",\"version\":\"" + kEngineVersion +
         "\",\"sourceCommit\":\"" + CHEMDRAFT_AVOGADRO3D_AVOGADRO_COMMIT +
         "\",\"protocolVersion\":" + std::to_string(kProtocolVersion) + "}";
}

}  // namespace

// The WebAssembly module's surface: one session per Engine3dSession, fed one request line at a time.
EMSCRIPTEN_BINDINGS(avogadro3d_module) {
  emscripten::class_<Engine3dSession>("Engine3dSession")
      .constructor<>()
      .function("handle", emscripten::select_overload<std::string(const std::string&)>(&Engine3dSession::handle))
      .function("takeDiagnostics", &Engine3dSession::takeDiagnostics);
  emscripten::function("buildInfo", &buildInfo);
}
