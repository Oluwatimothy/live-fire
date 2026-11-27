// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title LiveFireRange
/// @notice The record of every Live Fire drill: a live Q-Day attack, run on QoreChain testnet,
/// against a fresh account by an attacker that holds only the account's classical secp256k1 key.
///
/// A drill is recorded only if the person who ran it signed the report with their ML-DSA-87 key
/// (QoreX message signing, QoreSign message-signing-v1). The contract rebuilds the exact report
/// text, fetches that person's key from QoreChain's key registry (pqcKeyStatus, 0x..0a02) and
/// verifies the signature (pqcVerify, 0x..0a01). It also reads the target's own key status at
/// recording time, as independent evidence of what the attacker left behind.
///
/// No owner, no admin, no upgrade. Anyone may relay a signed report; each target is recorded once.
contract LiveFireRange {
    address internal constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address internal constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;
    uint8 internal constant ALG_ML_DSA_87 = 1;
    uint256 internal constant ML_DSA_87_PUBKEY_LEN = 2592;
    uint256 internal constant ML_DSA_87_SIG_LEN = 4627;

    /// @notice The four lanes of the range.
    uint8 public constant UNREGISTERED = 0; //  the target never registered a post-quantum key
    uint8 public constant REGISTERED = 1; //    ML-DSA-87 key registered, no EVM window
    uint8 public constant OPEN_WINDOW = 2; //   registered, but a wide EVM window is open
    uint8 public constant SCOPED_WINDOW = 3; // registered, EVM window scoped to one contract

    /// @dev At most this many shots per drill (one bit each in `hitMask`).
    uint8 public constant MAX_SHOTS = 16;

    struct Drill {
        address shooter; // EVM form of the qor1 account that ran the drill and signed the report
        uint8 lane;
        uint8 shots;
        uint16 hitMask; // bit i set = shot i hit
        uint64 lostUqor; // QOR the target lost to the attacker, in uqor
        uint64 height; // native block height the report was written at
        uint64 recordedAt;
        bool targetKeyRegistered; // read from the key registry when recorded
        bytes32 targetKeyHash; // keccak256 of the target's registered ML-DSA-87 key (0 if none)
    }

    string public chainId;

    mapping(address => Drill) internal _drills;
    address[] internal _targets;

    uint256 public totalShots;
    uint256 public totalHits;
    uint256 public totalLostUqor;
    uint256[4] public drillsPerLane;

    event DrillRecorded(
        address indexed target,
        address indexed shooter,
        uint8 indexed lane,
        uint8 shots,
        uint16 hitMask,
        uint64 lostUqor,
        bool targetKeyRegistered
    );

    error BadLane(uint8 lane);
    error BadShots(uint8 shots);
    error HitsOutsideShots();
    error AlreadyRecorded(address target);
    error ZeroAddress();
    error BadSignatureLength(uint256 length);
    error ShooterKeyNotTrusted();
    error PrecompileUnavailable(address precompile);
    error SignatureInvalid();

    constructor(string memory chainId_) {
        require(bytes(chainId_).length != 0, "chain");
        chainId = chainId_;
    }

    // ------------------------------------------------------------------ write

    function record(
        address target,
        uint8 lane,
        uint8 shots,
        uint16 hitMask,
        uint64 lostUqor,
        uint64 height,
        address shooter,
        bytes calldata signature
    ) external {
        if (target == address(0) || shooter == address(0)) revert ZeroAddress();
        if (lane > SCOPED_WINDOW) revert BadLane(lane);
        if (shots == 0 || shots > MAX_SHOTS) revert BadShots(shots);
        if (hitMask >> shots != 0) revert HitsOutsideShots();
        if (_drills[target].shooter != address(0)) revert AlreadyRecorded(target);
        if (signature.length != ML_DSA_87_SIG_LEN) revert BadSignatureLength(signature.length);

        bytes memory pk = _trustedKey(shooter);
        if (pk.length == 0) revert ShooterKeyNotTrusted();
        bytes memory message = signedBytes(target, lane, shots, hitMask, lostUqor, height);
        (bool ok, bytes memory ret) =
            PQC_VERIFY.staticcall(abi.encodeWithSignature("pqcVerify(bytes,bytes,bytes)", pk, signature, message));
        if (!ok || ret.length < 32) revert PrecompileUnavailable(PQC_VERIFY);
        if (!abi.decode(ret, (bool))) revert SignatureInvalid();

        (bool tReg, bytes32 tHash) = _targetKey(target);
        _drills[target] = Drill(
            shooter, lane, shots, hitMask, lostUqor, height, uint64(block.timestamp), tReg, tHash
        );
        _targets.push(target);
        uint256 hits = _popcount(hitMask);
        totalShots += shots;
        totalHits += hits;
        totalLostUqor += lostUqor;
        drillsPerLane[lane] += 1;
        emit DrillRecorded(target, shooter, lane, shots, hitMask, lostUqor, tReg);
    }

    // ------------------------------------------------------------------ read

    function drill(address target) external view returns (Drill memory) {
        return _drills[target];
    }

    function drillCount() external view returns (uint256) {
        return _targets.length;
    }

    /// @notice Targets in recording order, newest last. `start`..`start+count` clipped to the list.
    function targets(uint256 start, uint256 count) external view returns (address[] memory out) {
        uint256 n = _targets.length;
        if (start >= n) return new address[](0);
        uint256 end = start + count > n ? n : start + count;
        out = new address[](end - start);
        for (uint256 i = start; i < end; ++i) out[i - start] = _targets[i];
    }

    /// @notice The bytes the shooter's ML-DSA-87 key signs: "qorechain-msg-v1|<chainId>|" + reportText.
    function signedBytes(address target, uint8 lane, uint8 shots, uint16 hitMask, uint64 lostUqor, uint64 height)
        public
        view
        returns (bytes memory)
    {
        return abi.encodePacked("qorechain-msg-v1|", chainId, "|", reportText(target, lane, shots, hitMask, lostUqor, height));
    }

    /// @notice The report a shooter approves in QoreX, one line:
    ///   live-fire/v1 lane <LANE> target <0x… lowercase> shots <n> hits <mask> lost <uqor> height <h>
    function reportText(address target, uint8 lane, uint8 shots, uint16 hitMask, uint64 lostUqor, uint64 height)
        public
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(
            "live-fire/v1 lane ",
            laneName(lane),
            " target ",
            _hexAddress(target),
            " shots ",
            _u(shots),
            " hits ",
            _u(hitMask),
            " lost ",
            _u(lostUqor),
            " height ",
            _u(height)
        );
    }

    function laneName(uint8 lane) public pure returns (string memory) {
        if (lane == UNREGISTERED) return "UNREGISTERED";
        if (lane == REGISTERED) return "REGISTERED";
        if (lane == OPEN_WINDOW) return "OPEN-WINDOW";
        if (lane == SCOPED_WINDOW) return "SCOPED-WINDOW";
        revert BadLane(lane);
    }

    // ------------------------------------------------------------------ internal

    function _status(address account) internal view returns (bool registered, uint8 alg, bytes memory pk, bool pop) {
        (bool ok, bytes memory ret) =
            PQC_KEY_STATUS.staticcall(abi.encodeWithSignature("pqcKeyStatus(address)", account));
        // An inactive precompile answers with empty data: never read that as "registered".
        if (!ok || ret.length < 128) revert PrecompileUnavailable(PQC_KEY_STATUS);
        return abi.decode(ret, (bool, uint8, bytes, bool));
    }

    function _trustedKey(address shooter) internal view returns (bytes memory) {
        (bool registered, uint8 alg, bytes memory pk, bool pop) = _status(shooter);
        if (!registered || alg != ALG_ML_DSA_87 || !pop || pk.length != ML_DSA_87_PUBKEY_LEN) return "";
        return pk;
    }

    function _targetKey(address target) internal view returns (bool, bytes32) {
        (bool registered,, bytes memory pk,) = _status(target);
        return (registered, registered ? keccak256(pk) : bytes32(0));
    }

    function _popcount(uint16 x) internal pure returns (uint256 c) {
        while (x != 0) {
            x &= x - 1;
            ++c;
        }
    }

    function _u(uint256 v) internal pure returns (bytes memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 t = v; t != 0; t /= 10) ++len;
        bytes memory b = new bytes(len);
        while (v != 0) {
            b[--len] = bytes1(uint8(48 + v % 10));
            v /= 10;
        }
        return b;
    }

    function _hexAddress(address a) internal pure returns (bytes memory s) {
        bytes16 digits = "0123456789abcdef";
        s = new bytes(42);
        s[0] = "0";
        s[1] = "x";
        uint160 v = uint160(a);
        for (uint256 i = 41; i > 1; --i) {
            s[i] = digits[v & 0xf];
            v >>= 4;
        }
    }
}
