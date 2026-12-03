// SPDX-License-Identifier: YadaCoin Open Source License (YOSL) v1.1
pragma solidity 0.8.24;

import "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @dev Forces Hardhat to emit the IERC1271 artifact the upgrades plugin reads.
abstract contract IERC1271CompileStub is IERC1271 {}
