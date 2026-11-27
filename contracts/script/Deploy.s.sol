// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {LiveFireRange} from "../src/LiveFireRange.sol";

contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        vm.startBroadcast(pk);
        LiveFireRange range = new LiveFireRange("qorechain-diana");
        vm.stopBroadcast();
        console.log("LiveFireRange", address(range));
    }
}
