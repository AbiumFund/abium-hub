// SPDX-License-Identifier: MIT
// ARCHIVED. DO NOT DEPLOY. Not audited, has known problems, does not belong to the current Abium network.
// В АРХИВЕ. НЕ ИСПОЛЬЗОВАТЬ. Аудита не было, есть известные проблемы, к текущей сети Abium отношения не имеет.
// See archive/contracts/README.md
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title WABM — обёрнутый ABM (ERC-20 + EIP-2612), 1:1 к родной монете сети Abium
/// @notice ВНИМАНИЕ: это обёртка монеты той сети, где контракт развёрнут. В Ethereum или Base это ETH, а не ABM.
///         Нужен приложениям, которые работают только с ERC-20 (DEX, пулы, мосты). Как WETH в Ethereum.
contract WABM is ERC20, ERC20Permit, ReentrancyGuard {
    event Deposit(address indexed account, uint256 amount);
    event Withdrawal(address indexed account, uint256 amount);

    constructor() ERC20("Wrapped ABM", "WABM") ERC20Permit("Wrapped ABM") {}

    receive() external payable {
        deposit();
    }

    function deposit() public payable {
        _mint(msg.sender, msg.value);
        emit Deposit(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external nonReentrant {
        _burn(msg.sender, amount);
        emit Withdrawal(msg.sender, amount);
        Address.sendValue(payable(msg.sender), amount);
    }
}
