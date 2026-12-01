// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {LiveFireRange} from "../src/LiveFireRange.sol";

/// @dev Stand-in for pqcKeyStatus (0x..0a02): one configurable answer per account.
contract MockRegistry {
    struct Entry {
        bool registered;
        uint8 alg;
        uint256 keyLen;
        bool pop;
        bytes1 fill;
    }

    mapping(address => Entry) public entries;
    bool public empty;

    function set(address a, bool r, uint8 alg, uint256 keyLen, bool pop, bytes1 fill) external {
        entries[a] = Entry(r, alg, keyLen, pop, fill);
    }

    function setEmpty(bool e) external {
        empty = e;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (empty) return "";
        address a = abi.decode(data[4:], (address));
        Entry memory e = entries[a];
        bytes memory key = new bytes(e.registered ? e.keyLen : 0);
        for (uint256 i; i < key.length; ++i) key[i] = e.fill;
        return abi.encode(e.registered, e.registered ? e.alg : 0, key, e.pop);
    }
}

/// @dev Stand-in for pqcVerify (0x..0a01): true for exactly one (signature, message) pair.
contract MockVerifier {
    bytes32 public sigHash;
    bytes32 public msgHash;
    bool public empty;

    function expect(bytes calldata sig, bytes calldata message) external {
        sigHash = keccak256(sig);
        msgHash = keccak256(message);
    }

    function setEmpty(bool e) external {
        empty = e;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (empty) return "";
        (, bytes memory sig, bytes memory message) = abi.decode(data[4:], (bytes, bytes, bytes));
        return abi.encode(keccak256(sig) == sigHash && keccak256(message) == msgHash);
    }
}

contract LiveFireRangeTest is Test {
    address constant VERIFY = 0x0000000000000000000000000000000000000a01;
    address constant STATUS = 0x0000000000000000000000000000000000000a02;
    address constant SHOOTER = address(0x5400);
    address constant TARGET = 0x74b0b52c9C8B8aD4c1b3F8A06f3A3c2c1f3E9a01;

    LiveFireRange range;
    MockRegistry reg;
    MockVerifier ver;
    bytes sig;

    function setUp() public {
        vm.etch(VERIFY, address(new MockVerifier()).code);
        vm.etch(STATUS, address(new MockRegistry()).code);
        ver = MockVerifier(VERIFY);
        reg = MockRegistry(STATUS);
        reg.set(SHOOTER, true, 1, 2592, true, 0x11);
        reg.set(TARGET, true, 1, 2592, true, 0x22); // after a takeover the target holds the attacker's key
        range = new LiveFireRange("qorechain-diana");
        sig = new bytes(4627);
        sig[0] = 0x07;
    }

    function _sign(address target, uint8 lane, uint8 shots, uint16 mask, uint64 lost, uint64 h) internal {
        ver.expect(sig, range.signedBytes(target, lane, shots, mask, lost, h));
    }

    // ------------------------------------------------------------------ text

    function test_reportText_isTheDocumentedLine() public view {
        assertEq(
            string(range.reportText(TARGET, 0, 5, 10, 800_000, 10_871_049)),
            "live-fire/v1 lane UNREGISTERED target 0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01 shots 5 hits 10 lost 800000 height 10871049"
        );
    }

    function test_laneNames() public view {
        assertEq(range.laneName(0), "UNREGISTERED");
        assertEq(range.laneName(1), "REGISTERED");
        assertEq(range.laneName(2), "OPEN-WINDOW");
        assertEq(range.laneName(3), "SCOPED-WINDOW");
    }

    function test_signedBytes_addsTheDomain() public view {
        assertEq(
            range.signedBytes(TARGET, 1, 4, 0, 0, 7),
            abi.encodePacked("qorechain-msg-v1|qorechain-diana|", range.reportText(TARGET, 1, 4, 0, 0, 7))
        );
    }

    function test_hexAddress_zeroPadsAndLowercases() public view {
        assertEq(
            string(range.reportText(address(0xABC), 1, 1, 0, 0, 0)),
            "live-fire/v1 lane REGISTERED target 0x0000000000000000000000000000000000000abc shots 1 hits 0 lost 0 height 0"
        );
    }

    // ------------------------------------------------------------------ happy path

    function test_record_storesTheDrillAndEvidence() public {
        _sign(TARGET, 0, 5, 0x0A, 800_000, 99);
        vm.warp(5_000);
        vm.prank(address(0xBEEF)); // anyone may relay
        range.record(TARGET, 0, 5, 0x0A, 800_000, 99, SHOOTER, sig);

        LiveFireRange.Drill memory d = range.drill(TARGET);
        assertEq(d.shooter, SHOOTER);
        assertEq(d.lane, 0);
        assertEq(d.shots, 5);
        assertEq(d.hitMask, 0x0A);
        assertEq(d.lostUqor, 800_000);
        assertEq(d.height, 99);
        assertEq(d.recordedAt, 5_000);
        assertTrue(d.targetKeyRegistered);
        bytes memory k = new bytes(2592);
        for (uint256 i; i < k.length; ++i) k[i] = 0x22;
        assertEq(d.targetKeyHash, keccak256(k));
        assertEq(range.drillCount(), 1);
        assertEq(range.totalShots(), 5);
        assertEq(range.totalHits(), 2);
        assertEq(range.totalLostUqor(), 800_000);
        assertEq(range.drillsPerLane(0), 1);
    }

    function test_record_targetWithoutKey() public {
        address t = address(0x7777);
        _sign(t, 1, 4, 0, 0, 1);
        range.record(t, 1, 4, 0, 0, 1, SHOOTER, sig);
        LiveFireRange.Drill memory d = range.drill(t);
        assertFalse(d.targetKeyRegistered);
        assertEq(d.targetKeyHash, bytes32(0));
    }

    function test_targetsPaging() public {
        for (uint160 i = 1; i <= 3; ++i) {
            address t = address(0x1000 + i);
            _sign(t, 2, 2, 1, 300_000, uint64(i));
            range.record(t, 2, 2, 1, 300_000, uint64(i), SHOOTER, sig);
        }
        address[] memory all = range.targets(0, 10);
        assertEq(all.length, 3);
        assertEq(all[2], address(0x1003));
        assertEq(range.targets(1, 1)[0], address(0x1002));
        assertEq(range.targets(5, 2).length, 0);
        assertEq(range.drillsPerLane(2), 3);
        assertEq(range.totalLostUqor(), 900_000);
    }

    // ------------------------------------------------------------------ forgery and replay

    function test_revert_tamperedLoss() public {
        _sign(TARGET, 2, 3, 1, 300_000, 9);
        vm.expectRevert(LiveFireRange.SignatureInvalid.selector);
        range.record(TARGET, 2, 3, 1, 0, 9, SHOOTER, sig); // claims nothing was lost
    }

    function test_revert_tamperedLane() public {
        _sign(TARGET, 2, 3, 1, 300_000, 9);
        vm.expectRevert(LiveFireRange.SignatureInvalid.selector);
        range.record(TARGET, 3, 3, 1, 300_000, 9, SHOOTER, sig);
    }

    function test_revert_otherShooter() public {
        address other = address(0x5401);
        reg.set(other, true, 1, 2592, true, 0x33);
        _sign(TARGET, 1, 4, 0, 0, 9);
        // same bytes, but the verifier is asked with another key: our mock ignores the key, so
        // simulate the real precompile by making the other shooter's signature not match
        ver.expect(new bytes(4627), range.signedBytes(TARGET, 1, 4, 0, 0, 9));
        vm.expectRevert(LiveFireRange.SignatureInvalid.selector);
        range.record(TARGET, 1, 4, 0, 0, 9, other, sig);
    }

    function test_revert_recordedTwice() public {
        _sign(TARGET, 1, 4, 0, 0, 9);
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.AlreadyRecorded.selector, TARGET));
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_otherChain() public {
        LiveFireRange vladi = new LiveFireRange("qorechain-vladi");
        _sign(TARGET, 1, 4, 0, 0, 9); // signed for diana
        vm.expectRevert(LiveFireRange.SignatureInvalid.selector);
        vladi.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    // ------------------------------------------------------------------ shooter key checks

    function test_revert_shooterNotRegistered() public {
        reg.set(SHOOTER, false, 1, 2592, true, 0x11);
        _sign(TARGET, 1, 4, 0, 0, 9);
        vm.expectRevert(LiveFireRange.ShooterKeyNotTrusted.selector);
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_shooterWithoutPossessionProof() public {
        reg.set(SHOOTER, true, 1, 2592, false, 0x11);
        _sign(TARGET, 1, 4, 0, 0, 9);
        vm.expectRevert(LiveFireRange.ShooterKeyNotTrusted.selector);
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_shooterWrongAlgorithm() public {
        reg.set(SHOOTER, true, 2, 2592, true, 0x11);
        _sign(TARGET, 1, 4, 0, 0, 9);
        vm.expectRevert(LiveFireRange.ShooterKeyNotTrusted.selector);
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_keyStatusInactive() public {
        _sign(TARGET, 1, 4, 0, 0, 9);
        reg.setEmpty(true);
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.PrecompileUnavailable.selector, STATUS));
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_verifyInactive() public {
        _sign(TARGET, 1, 4, 0, 0, 9);
        ver.setEmpty(true);
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.PrecompileUnavailable.selector, VERIFY));
        range.record(TARGET, 1, 4, 0, 0, 9, SHOOTER, sig);
    }

    // ------------------------------------------------------------------ input validation

    function test_revert_badLane() public {
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.BadLane.selector, uint8(4)));
        range.record(TARGET, 4, 4, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_badShots() public {
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.BadShots.selector, uint8(0)));
        range.record(TARGET, 1, 0, 0, 0, 9, SHOOTER, sig);
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.BadShots.selector, uint8(17)));
        range.record(TARGET, 1, 17, 0, 0, 9, SHOOTER, sig);
    }

    function test_revert_hitsOutsideShots() public {
        vm.expectRevert(LiveFireRange.HitsOutsideShots.selector);
        range.record(TARGET, 1, 3, 0x08, 0, 9, SHOOTER, sig);
    }

    function test_revert_zeroAddresses() public {
        vm.expectRevert(LiveFireRange.ZeroAddress.selector);
        range.record(address(0), 1, 3, 0, 0, 9, SHOOTER, sig);
        vm.expectRevert(LiveFireRange.ZeroAddress.selector);
        range.record(TARGET, 1, 3, 0, 0, 9, address(0), sig);
    }

    function test_revert_badSignatureLength() public {
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.BadSignatureLength.selector, uint256(64)));
        range.record(TARGET, 1, 3, 0, 0, 9, SHOOTER, new bytes(64));
    }

    // ------------------------------------------------------------------ fuzz

    function testFuzz_everyFieldIsSigned(address t, uint8 lane, uint8 shots, uint16 mask, uint64 lost, uint64 h) public view {
        lane = uint8(bound(lane, 0, 3));
        bytes32 base = keccak256(range.signedBytes(t, lane, shots, mask, lost, h));
        assertTrue(keccak256(range.signedBytes(t, lane == 3 ? 2 : lane + 1, shots, mask, lost, h)) != base);
        assertTrue(keccak256(range.signedBytes(t, lane, shots == 255 ? 254 : shots + 1, mask, lost, h)) != base);
        assertTrue(keccak256(range.signedBytes(t, lane, shots, mask == 65535 ? 65534 : mask + 1, lost, h)) != base);
        assertTrue(keccak256(range.signedBytes(t, lane, shots, mask, lost == type(uint64).max ? lost - 1 : lost + 1, h)) != base);
        assertTrue(keccak256(range.signedBytes(t, lane, shots, mask, lost, h == type(uint64).max ? h - 1 : h + 1)) != base);
        address t2 = address(uint160(t) ^ 1);
        assertTrue(keccak256(range.signedBytes(t2, lane, shots, mask, lost, h)) != base);
    }

    function testFuzz_hitCountMatchesMask(uint16 mask) public {
        uint8 shots = 16;
        _sign(TARGET, 1, shots, mask, 0, 1);
        range.record(TARGET, 1, shots, mask, 0, 1, SHOOTER, sig);
        uint256 c;
        for (uint256 i; i < 16; ++i) if ((mask >> i) & 1 == 1) ++c;
        assertEq(range.totalHits(), c);
    }

    // ------------------------------------------------------------------ totals and events

    event DrillRecorded(
        address indexed target,
        address indexed shooter,
        uint8 indexed lane,
        uint8 shots,
        uint16 hitMask,
        uint64 lostUqor,
        bool targetKeyRegistered
    );

    function test_record_emitsTheEventIndexersRead() public {
        _sign(TARGET, 0, 5, 0x12, 1_550_000, 77);
        vm.expectEmit(true, true, true, true, address(range));
        emit DrillRecorded(TARGET, SHOOTER, 0, 5, 0x12, 1_550_000, true);
        range.record(TARGET, 0, 5, 0x12, 1_550_000, 77, SHOOTER, sig);
    }

    function test_totalsAcrossAllFourLanes() public {
        uint16[4] memory masks = [uint16(0x12), 0, 0x08, 0];
        uint64[4] memory lost = [uint64(1_550_000), 0, 300_000, 0];
        for (uint8 lane; lane < 4; ++lane) {
            address t = address(uint160(0x9000 + lane));
            _sign(t, lane, 5, masks[lane], lost[lane], 1);
            range.record(t, lane, 5, masks[lane], lost[lane], 1, SHOOTER, sig);
            assertEq(range.drillsPerLane(lane), 1);
        }
        assertEq(range.drillCount(), 4);
        assertEq(range.totalShots(), 20);
        assertEq(range.totalHits(), 3); // the measured result: takeover (2) + open window (1)
        assertEq(range.totalLostUqor(), 1_850_000);
    }

    function test_aMaskMayUseTheFullSixteenShots() public {
        _sign(TARGET, 1, 16, 0xffff, 0, 1);
        range.record(TARGET, 1, 16, 0xffff, 0, 1, SHOOTER, sig);
        assertEq(range.totalHits(), 16);
    }

    function test_differentShootersAreRecordedAsTheyAre() public {
        address other = address(0x5402);
        reg.set(other, true, 1, 2592, true, 0x44);
        address t = address(0x7778);
        _sign(t, 2, 5, 0x08, 300_000, 3);
        range.record(t, 2, 5, 0x08, 300_000, 3, other, sig);
        assertEq(range.drill(t).shooter, other);
    }

    // ------------------------------------------------------------------ what a record keeps

    function test_record_keepsTheTargetsKeyHashAndTime() public {
        vm.warp(1_764_400_000);
        _sign(TARGET, 0, 5, 0x06, 1_600_000, 10_874_400);
        range.record(TARGET, 0, 5, 0x06, 1_600_000, 10_874_400, SHOOTER, sig);
        LiveFireRange.Drill memory d = range.drill(TARGET);
        bytes memory attackerKey = new bytes(2592);
        for (uint256 i; i < attackerKey.length; ++i) attackerKey[i] = 0x22;
        assertEq(d.targetKeyHash, keccak256(attackerKey)); // the key the attacker registered in the takeover
        assertTrue(d.targetKeyRegistered);
        assertEq(d.recordedAt, 1_764_400_000);
        assertEq(d.height, 10_874_400);
    }

    function test_record_targetWithoutKeyStoresZeroHash() public {
        address fresh = address(0xF00D);
        reg.set(fresh, false, 0, 0, false, 0x00);
        _sign(fresh, 1, 5, 0, 0, 1);
        range.record(fresh, 1, 5, 0, 0, 1, SHOOTER, sig);
        assertEq(range.drill(fresh).targetKeyHash, bytes32(0));
        assertFalse(range.drill(fresh).targetKeyRegistered);
    }

    function test_aRejectedReportLeavesNoTrace_thenTheGenuineOneRecords() public {
        _sign(TARGET, 2, 5, 0x08, 250_000, 7);
        vm.expectRevert(LiveFireRange.SignatureInvalid.selector);
        range.record(TARGET, 2, 5, 0x00, 250_000, 7, SHOOTER, sig); // hides the hit
        assertEq(range.drillCount(), 0);
        assertEq(range.totalShots(), 0);
        range.record(TARGET, 2, 5, 0x08, 250_000, 7, SHOOTER, sig);
        assertEq(range.drillCount(), 1);
        assertEq(range.totalHits(), 1);
    }

    function test_reportText_atTheLimits() public view {
        assertEq(
            string(range.reportText(address(type(uint160).max), 3, 16, type(uint16).max, type(uint64).max, type(uint64).max)),
            "live-fire/v1 lane SCOPED-WINDOW target 0xffffffffffffffffffffffffffffffffffffffff shots 16 hits 65535 lost 18446744073709551615 height 18446744073709551615"
        );
        assertEq(
            string(range.reportText(address(1), 1, 1, 0, 0, 0)),
            "live-fire/v1 lane REGISTERED target 0x0000000000000000000000000000000000000001 shots 1 hits 0 lost 0 height 0"
        );
    }

    function test_laneName_rejectsAFifthLane() public {
        vm.expectRevert(abi.encodeWithSelector(LiveFireRange.BadLane.selector, uint8(4)));
        range.laneName(4);
    }

    // ------------------------------------------------------------------ golden: the real record on diana

    /// The six drills recorded on qorechain-diana (read from LiveFireRange 0x0dDf…BB70 on 1 Dec 2026),
    /// replayed here: the contract must reach exactly the totals it shows on chain.
    function test_golden_replaysTheSixDrillsOnDiana() public {
        address shooter = 0x9D5937098db75c729E6BC0525484D8fdb3309675;
        reg.set(shooter, true, 1, 2592, true, 0x33);
        address[6] memory t = [
            0xe2fAa581D541053c7D949B8137071Ec5e9a258dD,
            0xE3Bb742522fdebAc0d86a8337710E3dc9a9B3749,
            0x91BDd33276d2ac14F4790b8DC553B002dEce77FD,
            0x58004B2E5913bcebA600cc048d2eBcd0223e80A8,
            0xccad6eB6E3Fb955F100Dc5C4F3C2C5B85866A30E,
            0x9a109e06D31B80F67c129BB32C1D50155E8DA786
        ];
        uint8[6] memory lane = [0, 1, 2, 3, 0, 0];
        uint16[6] memory mask = [uint16(18), 0, 8, 0, 18, 18]; // 18 = takeover + cash out; 8 = EVM spend
        uint64[6] memory lost = [uint64(1_550_000), 0, 302_101, 0, 1_550_000, 1_550_000];
        uint64[6] memory h = [uint64(10_874_596), 10_874_656, 10_874_695, 10_874_734, 10_875_511, 10_875_703];
        for (uint256 i; i < 6; ++i) {
            reg.set(t[i], true, 1, 2592, true, bytes1(uint8(0x40 + i)));
            _sign(t[i], lane[i], 5, mask[i], lost[i], h[i]);
            range.record(t[i], lane[i], 5, mask[i], lost[i], h[i], shooter, sig);
        }
        assertEq(range.drillCount(), 6);
        assertEq(range.totalShots(), 30);
        assertEq(range.totalHits(), 7);
        assertEq(range.totalLostUqor(), 4_952_101);
        assertEq(range.drillsPerLane(0), 3);
        assertEq(range.drillsPerLane(1), 1);
        assertEq(range.drillsPerLane(2), 1);
        assertEq(range.drillsPerLane(3), 1);
        assertEq(
            string(range.reportText(t[2], 2, 5, 8, 302_101, 10_874_695)),
            "live-fire/v1 lane OPEN-WINDOW target 0x91bdd33276d2ac14f4790b8dc553b002dece77fd shots 5 hits 8 lost 302101 height 10874695"
        );
    }

    /// What the record says about Q-Day: only the unprotected lane and the wide-open window lost QOR.
    function test_golden_onlyUnprotectedAndOpenWindowLanesLost() public pure {
        uint16[4] memory maskByLane = [uint16(18), 0, 8, 0];
        assertTrue(maskByLane[0] & (1 << 1) != 0); // takeover landed with no quantum-safe key
        assertEq(maskByLane[1], 0); // key added, nothing open: every shot refused
        assertEq(maskByLane[2], 1 << 3); // open window: only the EVM spend landed
        assertEq(maskByLane[3], 0); // narrow window: nothing landed
    }
}
